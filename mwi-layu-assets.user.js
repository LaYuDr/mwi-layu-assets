// ==UserScript==
// @name         资产助手
// @namespace    https://www.milkywayidle.com/mwi-layu-assets
// @version      0.1.20
// @author       柆雨
// @description  银河奶牛资产助手：按游戏原生市场价格估算资产，记录资产历史与分项变化，支持本地备份。
// @name:zh-CN   资产助手
// @homepageURL  https://github.com/LaYuDr/mwi-layu-assets
// @supportURL   https://github.com/LaYuDr/mwi-layu-assets/issues
// @updateURL    https://update.greasyfork.org/scripts/600009/%E8%B5%84%E4%BA%A7%E5%8A%A9%E6%89%8B.meta.js
// @downloadURL  https://update.greasyfork.org/scripts/600009/%E8%B5%84%E4%BA%A7%E5%8A%A9%E6%89%8B.user.js
// @match        https://www.milkywayidle.com/*
// @match        https://milkywayidle.com/*
// @match        https://www.milkywayidlecn.com/*
// @match        https://milkywayidlecn.com/*
// @match        https://test.milkywayidle.com/*
// @match        https://test.milkywayidlecn.com/*
// @run-at       document-start
// @grant        GM_addElement
// @grant        unsafeWindow
// @license      MIT
// ==/UserScript==
// MWI_LAYU_ASSETS_RUNTIME
/*
# 第三方代码与许可证

资产模块、只读桥接与页签协调逻辑从柆雨强化助手迁移，MIT，Copyright (c) LaYuDr。未包含强化公式、交易或上报模块。

### lz-string

```text
MIT License

Copyright (c) 2013 pieroxy

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```


测试专用物品 sprite 来自游戏官方素材，仅在本地夹具使用，不打包发布。

*/
// ---- source/assets/core.js ----
(function initAssetCore(root) {
  "use strict";
  // This namespace and protocol deliberately survive an enhancement-plugin split.
  const api = root.MWILayuAssets = root.MWILayuAssets || {};
  const protocol = "mwi-assets", version = 7;
  const coin = "/items/coin", inventory = "/item_locations/inventory";
  const validItemRe = /^\/items\/[a-z0-9_]+$/, validLocRe = /^\/item_locations\/[a-z0-9_]+$/, validRoomRe = /^\/house_rooms\/[a-z0-9_]+$/;
  const validQuoteRe = /^\/items\/[a-z0-9_]+:(?:[0-9]|1[0-9]|20)$/, validAbilityRe = /^\/abilities\/[a-z0-9_]+$/, validShrineRe = /^\/guild_buffs\/[a-z0-9_]+$/;
  const progressionFields = [["abilities", "abilityHrid", validAbilityRe], ["shrines", "guildBuffHrid", validShrineRe]];
  const beginnerAbilities = new Set(["poke", "scratch", "smack", "quick_shot", "water_strike", "fireball", "entangle", "minor_heal"]);
  const encoder = new TextEncoder(), defaultCollator = new Intl.Collator(), zhIntFormat = new Intl.NumberFormat("zh-CN");
  const itemsIndexCache = new WeakMap();
  function getItemsIndex(items) {
    if (!items || typeof items !== "object") return { abilityToItem: new Map(), creditConverters: [] };
    let cached = itemsIndexCache.get(items);
    if (!cached) {
      const abilityToItem = new Map(), creditConverters = [];
      for (const [itemHrid, detail] of Object.entries(items)) {
        const abilityHrid = detail?.abilityBookDetail?.abilityHrid;
        if (abilityHrid && !abilityToItem.has(abilityHrid)) abilityToItem.set(abilityHrid, itemHrid);
        if (detail?.guildCreditConversions?.length) creditConverters.push([itemHrid, detail]);
      }
      cached = { abilityToItem, creditConverters };
      itemsIndexCache.set(items, cached);
    }
    return cached;
  }
  const validItem = value => validItemRe.test(value || "");
  const amount = value => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER ? value : null;
  const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
  const text = value => typeof value === "string" ? value.slice(0, 200) : "";
  const key = row => `${row.itemHrid}:${row.enhancementLevel}`;
  function scope(value) {
    if (!/^api(?:-test)?\.milkywayidle(?:cn)?\.com$/.test(value?.server || "") || !Number.isSafeInteger(value.characterId) || value.characterId <= 0) throw new Error("资产角色标识无效");
    return { server: value.server, characterId: value.characterId };
  }
  function item(value) {
    if (!validItem(value?.itemHrid) || !Number.isSafeInteger(value.enhancementLevel ?? 0) || (value.enhancementLevel ?? 0) < 0 || (value.enhancementLevel ?? 0) > 20) throw new Error("资产物品数据无效");
    return { itemHrid: value.itemHrid, enhancementLevel: value.enhancementLevel ?? 0 };
  }
  function rows(value, transform, limit = 20000) {
    if (value == null) return null;
    if (!Array.isArray(value) || value.length > limit) throw new Error("资产明细格式或数量无效");
    return value.map(transform);
  }
  function normalize(value) {
    if (![1, 2, 3, 4].includes(value?.schema) || amount(value.observedAt) == null || value.observedAt > Date.now() + 60000 || !/^[a-f0-9]{64}$/.test(value.rulesId || "")) throw new Error("不支持的资产版本、配置或采集时间");
    const result = { schema: value.schema, ...scope(value), observedAt: value.observedAt, source: "game-state", rulesId: value.rulesId,
      items: rows(value.items, row => ({ ...item(row), stackKey: text(row.stackKey), id: count(row.id),
        itemLocationHrid: validLocRe.test(row.itemLocationHrid || "") ? row.itemLocationHrid : null, count: count(row.count) })),
      rooms: rows(value.rooms, row => {
        if (!validRoomRe.test(row?.houseRoomHrid || "")) throw new Error("房屋标识无效");
        return { houseRoomHrid: row.houseRoomHrid, level: count(row.level) != null && row.level <= 100 ? row.level : null };
      }, 500),
      listings: rows(value.listings, row => {
        if (!Number.isSafeInteger(row.id) || row.id <= 0) throw new Error("订单标识无效");
        return { ...item(row), id: row.id, isSell: typeof row.isSell === "boolean" ? row.isSell : null,
          status: text(row.status), price: amount(row.price), workingPrice: amount(row.workingPrice), coinsAvailable: amount(row.coinsAvailable),
          orderQuantity: count(row.orderQuantity), filledQuantity: count(row.filledQuantity), unclaimedItemCount: count(row.unclaimedItemCount),
          unclaimedCoinCount: amount(row.unclaimedCoinCount), createdTimestamp: text(row.createdTimestamp), updatedAt: text(row.updatedAt) };
      }), quotes: {} };
    for (const [id, quote] of Object.entries(value.quotes || {})) {
      if (!validQuoteRe.test(id)) throw new Error("行情标识无效");
      result.quotes[id] = { ask: amount(quote.ask), bid: amount(quote.bid), at: amount(quote.at), source: text(quote.source), stale: quote.stale === true };
    }
    if (value.schema >= 2) {
      const native = value.nativeMarket;
      result.nativeMarket = { version: Number.isSafeInteger(native?.version) && native.version > 0 ? native.version : null,
        observedAt: amount(native?.observedAt), source: text(native?.source) };
      for (const id of Object.keys(result.quotes)) result.quotes[id].native = amount(value.quotes[id].native);
    }
    if (Object.keys(result.quotes).length > 30000) throw new Error("行情数量超出限制");
    if (result.items && result.items.length > 1) {
      const keyed = result.items.map(row => [row, `${row.stackKey}:${key(row)}:${row.itemLocationHrid}`]);
      keyed.sort((a, b) => defaultCollator.compare(a[1], b[1]));
      result.items = keyed.map(pair => pair[0]);
    }
    result.rooms?.sort((a, b) => defaultCollator.compare(a.houseRoomHrid, b.houseRoomHrid));
    result.listings?.sort((a, b) => a.id - b.id);
    if (value.schema >= 4) {
      for (const [field, hrid, pattern] of progressionFields) {
        result[field] = rows(value[field], row => {
          if (!pattern.test(row?.[hrid] || "")) throw new Error("技能或神龛标识无效");
          return { [hrid]: row[hrid], level: count(row.level) != null && row.level <= 1000 ? row.level : null };
        }, 1000);
        result[field]?.sort((a, b) => defaultCollator.compare(a[hrid], b[hrid]));
      }
    }
    if (value.schema >= 3) {
      // Validate before omitting empty rows. Keep ambiguous/duplicate rows so
      // compaction cannot turn an incomplete valuation into a complete one.
      const frequencies = (values, identify) => {
        const counts = new Map();
        for (const row of values || []) { const id = identify(row); counts.set(id, (counts.get(id) || 0) + 1); }
        return counts;
      };
      const identity = row => row.stackKey || `${key(row)}:${row.itemLocationHrid}`;
      const itemCounts = frequencies(result.items, identity), orderCounts = frequencies(result.listings, row => row.id);
      result.items = result.items?.filter(row => row.count !== 0 || !row.itemLocationHrid || itemCounts.get(identity(row)) > 1) ?? null;
      result.listings = result.listings?.filter(row => !(["/market_listing_status/filled", "/market_listing_status/cancelled", "/market_listing_status/expired"].includes(row.status)
        && row.unclaimedItemCount === 0 && row.unclaimedCoinCount === 0 && orderCounts.get(row.id) === 1)).map(row => {
        const { price, workingPrice, createdTimestamp, updatedAt, ...asset } = row; return asset;
      }) ?? null;
      result.quotes = Object.fromEntries(Object.entries(result.quotes).map(([id, quote]) => [id, { native: quote.native }]));
    }
    return result;
  }
  function rules(value) {
    const result = { schema: 1, gameVersion: text(String(value?.versionTimestamp ?? value?.gameVersion ?? "")), items: {}, rooms: {} };
    const progression = value?.schema >= 2 || value?.fixedPrices != null || value?.levelExperienceTable != null || value?.guildBuffDetailMap != null;
    if (value?.fixedPrices != null) {
      result.fixedPrices = {};
      for (const [hrid, price] of Object.entries(value.fixedPrices)) {
        if (!validItem(hrid) || amount(price) == null || price <= 0) throw new Error("固定估值配置无效");
        result.fixedPrices[hrid] = price;
      }
    }
    if (progression) {
      result.schema = value?.fixedPrices != null ? 3 : 2; result.levelExperienceTable = {}; result.shrines = {};
      for (const [level, experience] of Object.entries(value.levelExperienceTable || {})) {
        if (/^\d{1,4}$/.test(level) && Number(level) <= 1000) result.levelExperienceTable[level] = amount(experience);
      }
      for (const [hrid, detail] of Object.entries(value.guildBuffDetailMap || value.shrines || {})) {
        if (!/^\/guild_buffs\/[a-z0-9_]+$/.test(hrid)) continue;
        const levelCosts = {};
        for (const [level, cost] of Object.entries(detail.levelCosts || {})) {
          if (!/^[1-9]\d{0,2}$|^1000$/.test(level) || !cost) continue;
          levelCosts[level] = { guildTokenCost: amount(cost.guildTokenCost),
            creditCosts: rows(cost.creditCosts, row => ({ ...item(row), count: amount(row.count) }), 1000) };
        }
        result.shrines[hrid] = { name: text(detail.name), isCombat: typeof detail.isCombat === "boolean" ? detail.isCombat : null, levelCosts };
      }
      if (Object.keys(result.shrines).length > 1000) throw new Error("神龛配置数量超出限制");
    }
    for (const [hrid, detail] of Object.entries(value?.itemDetailMap || value?.items || {})) {
      if (!validItem(hrid)) continue;
      result.items[hrid] = { name: text(detail.name), isTradable: typeof detail.isTradable === "boolean" ? detail.isTradable : null,
        categoryHrid: text(detail.categoryHrid), sellPrice: amount(detail.sellPrice), equipment: Boolean(detail.equipmentDetail || detail.equipment) };
      if (progression) {
        const book = detail.abilityBookDetail;
        result.items[hrid].abilityBookDetail = book ? { abilityHrid: /^\/abilities\/[a-z0-9_]+$/.test(book.abilityHrid || "") ? book.abilityHrid : null, experienceGain: amount(book.experienceGain) } : null;
        result.items[hrid].guildCreditConversions = rows(detail.guildCreditConversions, row => {
          if (!validItem(row.creditItemHrid)) throw new Error("公会信用点标识无效");
          return { creditItemHrid: row.creditItemHrid, itemCount: amount(row.itemCount), guildTokenCount: amount(row.guildTokenCount), creditCount: amount(row.creditCount) };
        }, 1000);
      }
    }
    for (const [hrid, detail] of Object.entries(value?.houseRoomDetailMap || value?.rooms || {})) {
      if (!/^\/house_rooms\/[a-z0-9_]+$/.test(hrid)) continue;
      const costs = {};
      for (const [level, inputs] of Object.entries(detail.upgradeCostsMap || {})) {
        if (!/^[1-9]\d?$|^100$/.test(level)) continue;
        costs[level] = rows(inputs, row => ({ ...item(row), count: count(row.count) }), 1000);
      }
      result.rooms[hrid] = { name: text(detail.name), upgradeCostsMap: costs };
    }
    if (Object.keys(result.items).length > 20000 || Object.keys(result.rooms).length > 500) throw new Error("配置数量超出限制");
    return result;
  }
  function writeCanonical(value, out) {
    if (value === null || typeof value !== "object") { out.push(JSON.stringify(value)); return; }
    if (Array.isArray(value)) {
      out.push("[");
      for (let i = 0; i < value.length; i++) {
        if (i) out.push(",");
        writeCanonical(value[i], out);
      }
      out.push("]");
      return;
    }
    const keys = Object.keys(value).sort();
    out.push("{");
    for (let i = 0; i < keys.length; i++) {
      if (i) out.push(",");
      const k = keys[i];
      out.push(JSON.stringify(k), ":");
      writeCanonical(value[k], out);
    }
    out.push("}");
  }
  function canonical(value) {
    const out = [];
    writeCanonical(value, out);
    return out.join("");
  }
  async function digestCanonical(textValue) {
    const bytes = await root.crypto.subtle.digest("SHA-256", encoder.encode(textValue));
    const arr = new Uint8Array(bytes);
    let hex = "";
    for (let i = 0; i < arr.length; i++) hex += arr[i].toString(16).padStart(2, "0");
    return hex;
  }
  async function digest(value) {
    return digestCanonical(canonical(value));
  }
  function houseMaterials(room, config) {
    const detail = config.rooms[room.houseRoomHrid], missingLevels = [], levels = [], merged = new Map();
    if (room.level == null) return { materials: [], levels, missingLevels: ["等级未知"] };
    for (let level = 1; level <= room.level; level += 1) {
      const inputs = detail?.upgradeCostsMap?.[level];
      if (!Array.isArray(inputs)) { missingLevels.push(level); continue; }
      levels.push({ level, materials: inputs });
      for (const row of inputs) {
        const id = key(row), previous = merged.get(id);
        merged.set(id, { ...row, count: row.count == null || previous?.count === null ? null : amount((previous?.count || 0) + row.count) });
      }
    }
    return { materials: [...merged.values()], levels, missingLevels };
  }
  function references(snapshot, config) {
    const found = new Map();
    for (const row of [...(snapshot.items || []), ...(snapshot.listings || []), ...(snapshot.rooms || []).flatMap(room => houseMaterials(room, config).materials)]) found.set(key(row), item(row));
    for (const row of snapshot.abilities || []) { const book = abilityBooks(row, config); found.set(key(book), item(book)); }
    if (snapshot.shrines?.some(row => row.level !== 0)) {
      for (const [itemHrid] of getItemsIndex(config.items).creditConverters) found.set(`${itemHrid}:0`, { itemHrid, enhancementLevel: 0 });
      for (const shrine of snapshot.shrines) for (const row of shrineMaterials(shrine, config).materials) found.set(key(row), item(row));
    }
    return [...found.values()];
  }
  function abilityBooks(ability, config) {
    const itemHrid = getItemsIndex(config.items).abilityToItem.get(ability.abilityHrid)
      || ability.abilityHrid.replace("/abilities/", "/items/");
    const book = config.items[itemHrid]?.abilityBookDetail;
    // MWITools uses 50 XP for these beginner books, 500 XP for the rest.
    // Prefer the game's explicit per-book value when available.
    const gain = book ? book.experienceGain : beginnerAbilities.has(ability.abilityHrid.slice(ability.abilityHrid.lastIndexOf("/") + 1)) ? 50 : 500;
    const xp = config.levelExperienceTable?.[ability.level];
    const books = ability.level > 0 && amount(xp) != null && gain > 0 ? amount(Number((1 + xp / gain).toFixed(1))) : null;
    return { itemHrid, enhancementLevel: 0, count: ability.level === 0 ? 0 : books };
  }
  function shrineMaterials(shrine, config) {
    const costs = config.shrines?.[shrine.guildBuffHrid]?.levelCosts, materials = [], missingLevels = [];
    if (shrine.level == null) return { materials, missingLevels: ["等级未知"] };
    const merged = new Map();
    for (let level = 1; level <= shrine.level; level++) {
      const cost = costs?.[level];
      if (!cost) { missingLevels.push(level); continue; }
      if (cost.guildTokenCost == null || !cost.creditCosts) missingLevels.push(level);
      for (const row of [{ itemHrid: "/items/guild_token", enhancementLevel: 0, count: cost.guildTokenCost }, ...(cost.creditCosts || [])]) {
        const previous = merged.get(key(row));
        merged.set(key(row), { ...row, count: row.count == null || previous?.count === null ? null : amount((previous?.count || 0) + row.count) });
      }
    }
    return { materials: [...merged.values()], missingLevels };
  }
  function shrinePrices(snapshot, config, policy) {
    const prices = new Map(), token = "/items/guild_token";
    const direct = id => policy === "native" && config.fixedPrices?.[id] != null ? config.fixedPrices[id] : id === coin ? 1 : (policy !== "native" || snapshot.nativeMarket?.version > 0) && snapshot.quotes[`${id}:0`]?.[policy] > 0 ? snapshot.quotes[`${id}:0`][policy] : null;
    for (const [id, detail] of getItemsIndex(config.items).creditConverters) {
      if (id === token || detail.isTradable === false && id !== coin && !(policy === "native" && config.fixedPrices?.[id] > 0)) continue;
      const price = direct(id);
      if (price == null) continue;
      for (const conversion of detail.guildCreditConversions) {
        if (!(conversion.itemCount > 0 && conversion.creditCount > 0)) continue;
        const cost = amount(price * conversion.itemCount / conversion.creditCount), previous = prices.get(conversion.creditItemHrid);
        if (cost != null && (previous == null || cost < previous)) prices.set(conversion.creditItemHrid, cost);
      }
    }
    let tokenPrice = direct(token);
    if (tokenPrice == null) for (const conversion of config.items[token]?.guildCreditConversions || []) {
      const credit = prices.get(conversion.creditItemHrid), count = conversion.guildTokenCount ?? conversion.itemCount;
      if (credit == null || !(count > 0 && conversion.creditCount > 0)) continue;
      const cost = amount(credit * conversion.creditCount / count);
      if (cost != null) tokenPrice = Math.max(tokenPrice ?? 0, cost);
    }
    if (tokenPrice != null) prices.set(token, tokenPrice);
    return prices;
  }
  function evaluate(snapshot, config, policy = snapshot.schema >= 2 ? "native" : "ask") {
    if (!["native", "ask", "bid"].includes(policy)) throw new Error("估值口径无效");
    const lines = [], houses = [], issues = [], totals = { cash: 0, inventory: 0, equipped: 0, other: 0, market: 0, houses: 0 };
    if (snapshot.schema >= 4) Object.assign(totals, { abilities: 0, shrines: 0 });
    const converted = snapshot.schema >= 4 && snapshot.shrines?.some(row => row.level !== 0) ? shrinePrices(snapshot, config, policy) : new Map();
    const categoryComplete = Object.fromEntries(Object.keys(totals).map(id => [id, true]));
    const unknownItems = () => { for (const id of ["cash", "inventory", "equipped", "other"]) categoryComplete[id] = false; };
    function value(row, category, location, extra = {}) {
      if (row.count === 0) return null;
      const quote = snapshot.quotes[key(row)] || null, definition = config.items[row.itemHrid];
      const fixedPrice = policy === "native" ? config.fixedPrices?.[row.itemHrid] : null;
      const price = fixedPrice ?? (category === "shrines" && converted.has(row.itemHrid) ? converted.get(row.itemHrid) : row.itemHrid === coin ? 1 : definition?.isTradable === false ? null : (policy !== "native" || snapshot.schema >= 2 && snapshot.nativeMarket?.version > 0) && quote?.[policy] > 0 ? quote[policy] : null);
      const subtotal = row.count != null && price != null ? amount(row.count * price) : null;
      const line = { ...row, category, location, name: definition?.name || row.itemHrid, price, subtotal, quote,
        reason: row.count == null ? "数量未知" : price == null && definition?.isTradable === false && row.itemHrid !== coin ? "不可交易，未估值" : price == null ? "缺少报价" : subtotal == null ? "数值超出安全范围" : fixedPrice != null ? `固定估值：${zhIntFormat.format(fixedPrice)} 金币/个` : "", ...extra };
      lines.push(line);
      if (subtotal != null) totals[category] += subtotal;
      else categoryComplete[category] = false;
      return line;
    }
    if (!snapshot.items) { issues.push("尚未读取完整物品清单"); unknownItems(); }
    if (!snapshot.listings) { issues.push("尚未读取完整挂单清单"); categoryComplete.market = false; }
    if (!snapshot.rooms) { issues.push("尚未读取完整房屋清单"); categoryComplete.houses = false; }
    const seen = new Set();
    for (const row of snapshot.items || []) {
      const id = row.stackKey || `${key(row)}:${row.itemLocationHrid}`;
      if (seen.has(id)) { issues.push("物品清单包含重复记录，已跳过重复项"); unknownItems(); continue; } seen.add(id);
      const equipped = config.items[row.itemHrid]?.equipment;
      const category = row.itemHrid === coin ? "cash" : row.itemLocationHrid === inventory ? "inventory" : equipped ? "equipped" : "other";
      if (!row.itemLocationHrid) { issues.push("存在位置未知的物品"); unknownItems(); }
      value(row, category, row.itemLocationHrid || "位置未知");
    }
    const seenOrders = new Set();
    for (const row of snapshot.listings || []) {
      if (seenOrders.has(row.id)) { issues.push("存在重复订单，已跳过重复项"); categoryComplete.market = false; continue; } seenOrders.add(row.id);
      if (row.status === "/market_listing_status/active") {
        if (row.isSell === true) {
          const remaining = row.orderQuantity != null && row.filledQuantity != null && row.orderQuantity >= row.filledQuantity ? row.orderQuantity - row.filledQuantity : null;
          value({ ...item(row), count: remaining }, "market", "出售中", { listingId: row.id });
        } else if (row.isSell === false) value({ itemHrid: coin, enhancementLevel: 0, count: row.coinsAvailable }, "market", "买单冻结", { listingId: row.id });
        else { issues.push(`订单 ${row.id} 方向未知`); categoryComplete.market = false; }
      } else if (!["/market_listing_status/filled", "/market_listing_status/cancelled", "/market_listing_status/expired"].includes(row.status)) { issues.push(`订单 ${row.id} 状态未知`); categoryComplete.market = false; }
      value({ ...item(row), count: row.unclaimedItemCount }, "market", "待领取物品", { listingId: row.id });
      value({ itemHrid: coin, enhancementLevel: 0, count: row.unclaimedCoinCount }, "market", "待领取金币", { listingId: row.id });
    }
    const seenRooms = new Set();
    for (const room of snapshot.rooms || []) {
      if (seenRooms.has(room.houseRoomHrid)) { issues.push("存在重复房屋，已跳过重复项"); categoryComplete.houses = false; continue; } seenRooms.add(room.houseRoomHrid);
      if (room.level === 0) continue;
      const costs = houseMaterials(room, config), materials = [];
      for (const row of costs.materials.filter(row => row.count !== 0)) materials.push(value(row, "houses", room.houseRoomHrid, { houseRoomHrid: room.houseRoomHrid }));
      const missing = costs.missingLevels.length || materials.some(line => line?.subtotal == null);
      if (missing) categoryComplete.houses = false;
      const known = materials.reduce((sum, line) => sum + (line?.subtotal || 0), 0);
      houses.push({ ...room, ...costs, name: config.rooms[room.houseRoomHrid]?.name || room.houseRoomHrid, lines: materials.filter(Boolean), known, complete: !missing });
      if (costs.missingLevels.length) issues.push(`${room.houseRoomHrid} 缺少建造配置：${costs.missingLevels.join("、")}`);
    }
    if (snapshot.schema >= 4) {
      for (const [field, idKey, title] of [["abilities", "abilityHrid", "技能"], ["shrines", "guildBuffHrid", "神龛"]]) {
        if (!snapshot[field]) { issues.push(`尚未读取完整${title}清单`); categoryComplete[field] = false; }
        const seen = new Set();
        for (const row of snapshot[field] || []) {
          if (seen.has(row[idKey])) { issues.push(`存在重复${title}，已跳过重复项`); categoryComplete[field] = false; continue; }
          seen.add(row[idKey]);
          if (row.level === 0) continue;
          if (field === "abilities") value(abilityBooks(row, config), field, `已学技能 · ${row.level ?? "未知"} 级（折算技能书）`, { abilityHrid: row.abilityHrid });
          else {
            const costs = shrineMaterials(row, config), detail = config.shrines?.[row.guildBuffHrid];
            if (costs.missingLevels.length) { issues.push(`${row.guildBuffHrid} 缺少神龛升级配置：${costs.missingLevels.join("、")}`); categoryComplete.shrines = false; }
            for (const material of costs.materials) value(material, field, `${detail?.name || row.guildBuffHrid} · 0 → ${row.level ?? "未知"} 级（公会共享）`, { guildBuffHrid: row.guildBuffHrid });
          }
        }
      }
    }
    const unpriced = lines.filter(line => line.subtotal == null).length;
    const total = Object.values(totals).reduce((a, b) => a + b, 0);
    if (amount(total) == null) issues.push("资产总额超出安全数值范围");
    for (const id of Object.keys(totals)) if (amount(totals[id]) == null) categoryComplete[id] = false;
    return { policy, lines, houses, totals, categoryComplete, knownTotal: amount(total), unpriced, issues: [...new Set(issues)],
      stale: lines.filter(line => line.itemHrid !== coin && line.quote?.stale).length, complete: !issues.length && !unpriced };
  }
  api.core = Object.freeze({ protocol, version, coin, inventory, amount, scope, key, normalize, rules, canonical, digest, digestCanonical, houseMaterials, references, evaluate });
})(globalThis);


// ---- source/assets/history.js ----
(function initAssetHistory(root) {
  "use strict";
  const api = root.MWILayuAssets, core = api.core;
  const dayMs = 86400000, offset = 8 * 3600000;
  const categories = Object.freeze({ total: "总资产", cash: "金币", inventory: "库存", equipped: "穿戴装备", other: "其他位置", market: "市场资产", houses: "房屋", abilities: "技能", shrines: "神龛" });
  const dayNumber = at => Math.floor((at + offset) / dayMs);
  const dayKeyCache = new Map();
  const dayKey = at => {
    const num = dayNumber(at);
    let key = dayKeyCache.get(num);
    if (key === undefined) {
      key = new Date(num * dayMs).toISOString().slice(0, 10);
      if (dayKeyCache.size >= 4096) dayKeyCache.clear();
      dayKeyCache.set(num, key);
    }
    return key;
  };
  const newer = (a, b) => !b || a.observedAt > b.observedAt || a.observedAt === b.observedAt && (a.id || "") > (b.id || "");
  function summarize(snapshot, config, policy = "native", basis = "complete", precomputedValuation = null) {
    const valuation = precomputedValuation && precomputedValuation.policy === policy ? precomputedValuation : core.evaluate(snapshot, config, policy);
    const values = { total: basis === "known" || valuation.complete ? valuation.knownTotal : null };
    for (const id of Object.keys(valuation.totals)) values[id] = basis === "known" || valuation.categoryComplete[id] ? valuation.totals[id] : null;
    return { id: snapshot.id, at: snapshot.observedAt, day: dayKey(snapshot.observedAt), values,
      basis, coverage: Object.keys(valuation.totals).join(","), knownTotal: valuation.knownTotal, unpriced: valuation.unpriced, stale: valuation.stale, valuation, snapshot, config };
  }
  function change(current, previous) {
    if (typeof current !== "number" || typeof previous !== "number" || !Number.isFinite(current) || !Number.isFinite(previous)) return { amount: null, percent: null };
    const amount = current - previous;
    return { amount, percent: previous === 0 ? current === 0 ? 0 : null : amount / previous * 100 };
  }
  function pointChange(current, previous, id = "total") {
    if (id === "total" && current?.coverage !== previous?.coverage) return { amount: null, percent: null };
    return change(current?.values[id], previous?.values[id]);
  }
  function build(entries, currentEntry, policy = "native", firstEntry = null, basis = "complete", summarizePoint = summarize) {
    const owner = currentEntry?.snapshot;
    const sameOwner = entry => entry?.snapshot.server === owner?.server && entry?.snapshot.characterId === owner?.characterId && (policy !== "native" || [2, 3, 4].includes(entry.snapshot.schema));
    const byId = new Map();
    for (const entry of entries || []) {
      if (!sameOwner(entry) || !entry.config || entry.snapshot.observedAt > owner.observedAt) continue;
      byId.set(entry.snapshot.id, entry);
    }
    // The live overview is not a saved sampling point. Never append it to the chart.
    const points = [...byId.values()].sort((a, b) => a.snapshot.observedAt - b.snapshot.observedAt || a.snapshot.id.localeCompare(b.snapshot.id)).map(entry => summarizePoint(entry.snapshot, entry.config, policy, basis));
    const current = currentEntry?.config ? summarizePoint(owner, currentEntry.config, policy, basis, currentEntry.valuation) : null;
    const first = sameOwner(firstEntry) && firstEntry.config && firstEntry.snapshot.observedAt <= owner.observedAt ? summarizePoint(firstEntry.snapshot, firstEntry.config, policy, basis) : points[0] || null;
    return assemble(points, current, first);
  }
  function assemble(points, current, first = points[0] || null) {
    let baseline = null;
    if (current) {
      for (let i = points.length - 1; i >= 0; i--) {
        if (points[i].day < current.day) { baseline = points[i]; break; }
      }
    }
    if (!baseline && first?.at < current?.at) baseline = first;
    const byDay = new Map();
    for (let i = 0; i < points.length; i++) byDay.set(points[i].day, points[i]);
    const dayPoints = [...byDay.values()];
    const currentDay = current ? dayNumber(current.at) : null;
    let yesterday = null, recentSum = 0, recentCount = 0;
    const daily = new Array(dayPoints.length);
    for (let index = 0; index < dayPoints.length; index++) {
      const point = dayPoints[index], previous = dayPoints[index - 1];
      const pDay = dayNumber(point.at);
      const adjacent = previous && pDay - dayNumber(previous.at) === 1;
      const delta = adjacent ? pointChange(point, previous).amount : null;
      const item = { ...point, delta };
      daily[index] = item;
      if (currentDay != null) {
        if (pDay === currentDay - 1) yesterday = point;
        if (pDay > currentDay - 7 && delta != null) { recentSum += delta; recentCount++; }
      }
    }
    const today = pointChange(current, yesterday).amount;
    return { points, current, first, baseline, daily, today, average: recentCount ? recentSum / recentCount : null, averageDays: recentCount };
  }
  function buildSummaries(summaries, currentEntry, basis = "known") {
    const owner = currentEntry?.snapshot;
    const points = [];
    for (const row of summaries || []) {
      if (row.server !== owner?.server || row.characterId !== owner?.characterId || row.observedAt > owner.observedAt) continue;
      const values = { total: basis === "known" || row.complete ? row.knownTotal : null };
      const totalKeys = Object.keys(row.totals);
      for (let i = 0; i < totalKeys.length; i++) {
        const id = totalKeys[i];
        values[id] = basis === "known" || row.categoryComplete[id] ? row.totals[id] : null;
      }
      points.push({ id: row.id, at: row.observedAt, day: dayKey(row.observedAt), basis, coverage: totalKeys.join(","),
        values, knownTotal: row.knownTotal, unpriced: row.unpriced, unpricedByCategory: row.unpricedByCategory, stale: row.stale,
        valuation: { totals: row.totals, categoryComplete: row.categoryComplete },
        snapshot: { id: row.id, schema: row.schema, server: row.server, characterId: row.characterId, observedAt: row.observedAt, rulesId: row.rulesId } });
    }
    points.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
    return assemble(points, currentEntry?.config ? summarize(owner, currentEntry.config, "native", basis, currentEntry.valuation) : null);
  }
  function createBuilder() {
    // The view treats loaded records/configs as immutable. New reads get new
    // objects; weak keys release discarded histories without a global ID cache.
    const cache = new WeakMap();
    function cached(snapshot, config, policy, basis, precomputedValuation = null) {
      let entry = cache.get(snapshot);
      if (!entry || entry.config !== config || entry.policy !== policy || entry.basis !== basis) {
        entry = { config, policy, basis, point: summarize(snapshot, config, policy, basis, precomputedValuation) };
        cache.set(snapshot, entry);
      }
      return entry.point;
    }
    return (entries, current, policy = "native", first = null, basis = "complete") => build(entries, current, policy, first, basis, cached);
  }
  function comparison(current, baseline) {
    return Object.keys(categories).map(id => ({ id, current: current?.values[id] ?? null, previous: baseline?.values[id] ?? null,
      ...pointChange(current, baseline, id) }));
  }
  function itemChanges(current, baseline, category) {
    if (!current || !baseline || !(category in current.values) || !(category in baseline.values)) return null;
    if (current.basis !== "known" && (!current.valuation.categoryComplete[category] || !baseline.valuation.categoryComplete[category])) return null;
    function aggregate(point) {
      const map = new Map();
      for (const row of point.valuation.lines.filter(row => row.category === category)) {
        const id = `${core.key(row)}:${row.houseRoomHrid || row.abilityHrid || row.guildBuffHrid || ""}`;
        const previous = map.get(id);
        map.set(id, { ...row,
          count: row.count == null || previous?.count === null ? null : (previous?.count || 0) + row.count,
          value: row.subtotal == null || previous?.value === null ? null : (previous?.value || 0) + row.subtotal });
      }
      return map;
    }
    const now = aggregate(current), before = aggregate(baseline);
    return [...new Set([...now.keys(), ...before.keys()])].map(id => {
      const a = now.get(id), b = before.get(id);
      const currentValue = a ? a.value : 0, previousValue = b ? b.value : 0;
      return { ...(a || b), currentCount: a ? a.count : 0, previousCount: b ? b.count : 0, current: currentValue, previous: previousValue,
        ...change(currentValue, previousValue) };
    }).filter(row => row.amount !== 0 || row.currentCount !== row.previousCount).sort((a, b) => (b.amount == null ? -1 : Math.abs(b.amount)) - (a.amount == null ? -1 : Math.abs(a.amount)));
  }
  function range(points, days, endAt = points.at(-1)?.at) {
    if (days === "all") return points;
    return points.filter(point => dayNumber(point.at) >= dayNumber(endAt) - Number(days) + 1);
  }
  api.history = Object.freeze({ categories, dayMs, dayNumber, dayKey, newer, summarize, change, pointChange, build, buildSummaries, createBuilder, comparison, itemChanges, range });
})(globalThis);


// ---- source/assets/analysis.js ----
(function initAssetAnalysis(root) {
  "use strict";
  const api = root.MWILayuAssets, { core, history } = api;
  const databaseName = "mwi-assets-analysis", channelName = "mwi-assets:analysis:v1";
  const categoryIds = Object.freeze(Object.keys(history.categories).filter(id => id !== "total"));
  function categories(values = categoryIds) {
    if (!Array.isArray(values) || !values.length || values.some(id => !categoryIds.includes(id))) throw new Error("请至少选择一个有效的资产类别");
    return categoryIds.filter(id => values.includes(id));
  }
  function date(value) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value) throw new Error("请选择有效日期");
    return value;
  }
  function text(value) {
    if (typeof value !== "string" || value.length > 500) throw new Error("备注不能超过 500 字");
    return value.trim();
  }
  // Derive view totals only; cached valuations, original prices and snapshots stay intact.
  function select(model, chosen) {
    const ids = categories(chosen), cache = new Map();
    if (ids.length === categoryIds.length) return model;
    const coverage = ids.join(","), idSet = new Set(ids);
    const point = p => {
      if (!p) return p;
      let mapped = cache.get(p);
      if (!mapped) {
        let sum = 0, allFinite = true;
        for (let i = 0; i < ids.length; i++) {
          const v = p.values[ids[i]];
          if (Number.isFinite(v)) sum += v;
          else allFinite = false;
        }
        let unpriced = 0;
        if (p.unpricedByCategory) {
          for (let i = 0; i < ids.length; i++) unpriced += p.unpricedByCategory[ids[i]] || 0;
        } else {
          const lines = p.valuation.lines;
          for (let i = 0; i < lines.length; i++) {
            if (lines[i].subtotal == null && idSet.has(lines[i].category)) unpriced++;
          }
        }
        mapped = { ...p, coverage, values: { ...p.values, total: allFinite ? core.amount(sum) : null }, unpriced };
        cache.set(p, mapped);
      }
      return mapped;
    };
    const current = point(model.current), points = model.points.map(point);
    const currentDay = current ? history.dayNumber(current.at) : null;
    let yesterday = null, recentSum = 0, recentCount = 0;
    const daily = new Array(model.daily.length);
    for (let index = 0; index < model.daily.length; index++) {
      const p = model.daily[index], previous = model.daily[index - 1], now = point(p);
      const pDay = history.dayNumber(p.at);
      const delta = previous && pDay - history.dayNumber(previous.at) === 1 ? history.change(now.values.total, point(previous).values.total).amount : null;
      const item = { ...now, delta };
      daily[index] = item;
      if (currentDay != null) {
        if (pDay === currentDay - 1 && !yesterday) yesterday = item;
        if (pDay > currentDay - 7 && delta != null) { recentSum += delta; recentCount++; }
      }
    }
    return { ...model, points, current, first: point(model.first), baseline: point(model.baseline), daily,
      today: history.change(current?.values.total, yesterday?.values.total).amount,
      average: recentCount ? recentSum / recentCount : null, averageDays: recentCount };
  }
  function open(indexedDB = root.indexedDB) {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(databaseName, 1); let blocked = false;
      request.onupgradeneeded = () => {
        if (blocked) { request.transaction.abort(); return; }
        request.result.createObjectStore("preferences", { keyPath: ["server", "characterId"] });
        request.result.createObjectStore("notes", { keyPath: ["server", "characterId", "date"] }).createIndex("scope", ["server", "characterId"]);
      };
      request.onsuccess = () => { const db = request.result; if (blocked) { db.close(); return; } db.onversionchange = () => db.close(); resolve(db); };
      request.onerror = () => reject(request.error);
      request.onblocked = () => { blocked = true; reject(new Error("备注数据库被其他页签占用，请关闭旧页签后重试")); };
    });
  }
  function transaction(db, names, mode, run) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(names, mode); let result, failure;
      const fail = error => { failure = error; tx.abort(); };
      tx.oncomplete = () => resolve(result); tx.onerror = () => {};
      tx.onabort = () => reject(failure || tx.error || new Error("备注保存事务中止"));
      try { run(tx, value => { result = value; }, fail); } catch (error) { fail(error); }
    });
  }
  function read(db, owner) {
    const scope = core.scope(owner), key = [scope.server, scope.characterId];
    return transaction(db, ["preferences", "notes"], "readonly", (tx, done, fail) => {
      const result = { categories: [...categoryIds], notes: [] };
      const pref = tx.objectStore("preferences").get(key);
      pref.onsuccess = () => { try { if (pref.result) result.categories = categories(pref.result.categories); } catch (error) { fail(error); } };
      const notes = tx.objectStore("notes").index("scope").getAll(key);
      notes.onsuccess = () => { result.notes = notes.result.sort((a, b) => a.date.localeCompare(b.date)); };
      done(result);
    });
  }
  function saveCategories(db, owner, values) {
    const scope = core.scope(owner), selected = categories(values);
    return transaction(db, ["preferences"], "readwrite", (tx, done) => {
      tx.objectStore("preferences").put({ ...scope, categories: selected }); done(selected);
    });
  }
  function saveNote(db, owner, day, value, expectedRevision = null) {
    const scope = core.scope(owner), cleanDate = date(day), cleanText = text(value);
    return transaction(db, ["notes"], "readwrite", (tx, done, fail) => {
      const notes = tx.objectStore("notes"), key = [scope.server, scope.characterId, cleanDate], request = notes.get(key);
      request.onsuccess = () => {
        if ((request.result?.revision ?? null) !== expectedRevision) { fail(new Error("该日备注已在其他页面更改，请先重新载入备注；当前草稿仍保留")); return; }
        const record = { ...scope, date: cleanDate, text: cleanText, revision: root.crypto.randomUUID() };
        if (cleanText) notes.put(record); else notes.delete(key);
        done(cleanText ? record : null);
      };
    });
  }
  function validateBackup(data, owner) {
    const scope = core.scope(owner), incoming = core.scope(data?.scope);
    if (data?.protocol !== "mwi-assets-notes" || data.version !== 1 || scope.server !== incoming.server || scope.characterId !== incoming.characterId) throw new Error("请选择当前服务器、当前角色的备注备份（版本 1）");
    if (!Array.isArray(data.notes) || data.notes.length > 10000) throw new Error("备注备份格式无效或超过 10000 条");
    const seen = new Set();
    return data.notes.map(row => {
      const day = date(row?.date), content = text(row?.text);
      if (!content || seen.has(day)) throw new Error("备注备份包含空白内容或重复日期");
      seen.add(day); return { ...scope, date: day, text: content };
    });
  }
  async function exportNotes(db, owner) {
    const scope = core.scope(owner), { notes } = await read(db, scope);
    return { protocol: "mwi-assets-notes", version: 1, scope, notes: notes.map(({ date, text }) => ({ date, text })) };
  }
  function importNotes(db, owner, data) {
    const rows = validateBackup(data, owner);
    return transaction(db, ["notes"], "readwrite", (tx, done) => {
      const notes = tx.objectStore("notes"), result = { added: 0, skipped: 0 };
      for (const row of rows) {
        const request = notes.get([row.server, row.characterId, row.date]);
        request.onsuccess = () => { if (request.result) result.skipped++; else { notes.put({ ...row, revision: root.crypto.randomUUID() }); result.added++; } };
      }
      done(result);
    });
  }
  let connectionSeq = 0;
  function connect(callback) {
    const senderId = `analysis:${++connectionSeq}:${Math.random().toString(36).slice(2)}`;
    const receiveChannel = () => callback();
    const receiveEvent = event => { if (event?.detail === senderId) return; callback(); };
    let channel = null;
    try { if (typeof root.BroadcastChannel === "function") { channel = new root.BroadcastChannel(channelName); channel.onmessage = receiveChannel; } } catch {}
    root.addEventListener(channelName, receiveEvent);
    return {
      announce() {
        channel?.postMessage(null);
        const EventCtor = root.CustomEvent || root.Event;
        root.dispatchEvent(new EventCtor(channelName, { detail: senderId }));
      },
      close() { root.removeEventListener(channelName, receiveEvent); channel?.close(); }
    };
  }
  api.analysis = Object.freeze({ databaseName, categoryIds, categories, date, text, select, open, read, saveCategories, saveNote, validateBackup, exportNotes, importNotes, connect });
})(globalThis);


// ---- source/assets/store.js ----
(function initAssetStore(root) {
  "use strict";
  const api = root.MWILayuAssets, core = api.core;
  const databaseName = "mwi-assets", channelName = "mwi-assets:changed:v1";
  const dbVersion = 3, stores = ["rules", "snapshots", "heads", "leases", "contents", "summaries", "historyMeta"];
  const maxDeltaDepth = 31, summaryVersion = 1;
  const pause = () => new Promise(resolve => root.setTimeout(resolve, 0));
  function open(indexedDB = root.indexedDB) {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(databaseName, dbVersion); let blocked = false;
      request.onupgradeneeded = event => {
        if (blocked) { request.transaction.abort(); return; }
        const db = request.result;
        if (event.oldVersion < 1) {
          db.createObjectStore("rules", { keyPath: "id" });
          db.createObjectStore("snapshots", { keyPath: "id" }).createIndex("scope", ["server", "characterId"]);
          db.createObjectStore("heads", { keyPath: ["server", "characterId"] });
          db.createObjectStore("leases", { keyPath: "id" });
        }
        if (event.oldVersion < 2) db.createObjectStore("contents", { keyPath: "id" });
        if (event.oldVersion < 3) {
          request.transaction.objectStore("snapshots").createIndex("scopeTime", ["server", "characterId", "observedAt", "id"]);
          db.createObjectStore("summaries", { keyPath: "id" }).createIndex("scope", ["server", "characterId"]);
          db.createObjectStore("historyMeta", { keyPath: ["server", "characterId"] });
        }
      };
      request.onsuccess = () => { const db = request.result; if (blocked) { db.close(); return; } db.onversionchange = () => db.close(); resolve(db); };
      request.onerror = () => reject(request.error);
      request.onblocked = () => { blocked = true; reject(new Error("资产数据库升级被其他页签占用，请关闭旧页签后重试")); };
    });
  }
  function transaction(db, names, mode, run) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(names, mode); let result, failure;
      const fail = error => { failure = error; tx.abort(); };
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => {}; // onabort owns failure; never report an uncommitted write as saved.
      tx.onabort = () => reject(failure || tx.error || new Error("资产数据事务中止"));
      try { run(tx, value => { result = value; }, fail); } catch (error) { tx.abort(); reject(error); }
    });
  }
  async function prepare(snapshot, config, precomputedConfig = null) {
    if (precomputedConfig && precomputedConfig.data === config && /^[a-f0-9]{64}$/.test(precomputedConfig.id || "")) {
      return prepareRecord(snapshot, precomputedConfig);
    }
    const cleanRules = core.rules(config), rulesId = await core.digest(cleanRules);
    return prepareRecord(snapshot, { id: rulesId, data: cleanRules });
  }
  async function prepareRecord(snapshot, config) {
    const rulesId = config.id, clean = core.normalize({ ...snapshot, rulesId });
    const cleanKeys = Object.keys(clean).sort();
    const parts = Object.create(null);
    for (let i = 0; i < cleanKeys.length; i++) {
      const k = cleanKeys[i];
      parts[k] = core.canonical(clean[k]);
    }
    const buildCanon = (keys, overrideKey = null, overrideVal = null) => {
      const out = ["{"];
      for (let i = 0; i < keys.length; i++) {
        if (i) out.push(",");
        const k = keys[i];
        out.push(JSON.stringify(k), ":", k === overrideKey ? overrideVal : parts[k]);
      }
      out.push("}");
      return out.join("");
    };
    const fpCanon = buildCanon(cleanKeys, "observedAt", "0");
    const idCanon = buildCanon(cleanKeys);
    let data = null, contentCanon = null;
    if (clean.schema >= 3) {
      data = { schema: clean.schema, ...core.scope(clean), rulesId, items: clean.items, rooms: clean.rooms, listings: clean.listings, quotes: clean.quotes };
      if (clean.schema >= 4) { data.abilities = clean.abilities; data.shrines = clean.shrines; }
      contentCanon = buildCanon(Object.keys(data).sort());
    }
    const [fingerprint, id, contentId] = await Promise.all([
      core.digestCanonical(fpCanon),
      core.digestCanonical(idCanon),
      contentCanon ? core.digestCanonical(contentCanon) : null
    ]);
    const record = { ...clean, id, fingerprint }, prepared = { record, config };
    if (record.schema >= 3) {
      const { items, rooms, listings, quotes, abilities, shrines, ...header } = record;
      prepared.content = { id: contentId, data };
      prepared.storedRecord = { ...header, contentId };
    }
    return prepared;
  }
  function expand(record, content) {
    if (record.schema < 3 && !own(record, "legacyContentId")) return record;
    const id = record.schema >= 3 ? record.contentId : record.legacyContentId, data = content?.data;
    if (!/^[a-f0-9]{64}$/.test(id || "") || content?.id !== id || data?.schema !== record.schema
      || data.server !== record.server || data.characterId !== record.characterId || data.rulesId !== record.rulesId) throw new Error("资产内容缺失或角色、配置引用不一致");
    const { contentId, legacyContentId, ...header } = record;
    return { ...header, items: data.items, rooms: data.rooms, listings: data.listings, quotes: data.quotes,
      ...(record.schema >= 4 ? { abilities: data.abilities, shrines: data.shrines } : {}) };
  }
  // Storage encoding is independent of the immutable logical snapshot/content hashes.
  const fields = ["items", "rooms", "listings", "quotes", "abilities", "shrines"];
  const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
  function same(a, b) {
    if (a === b) return true;
    if (a == null || b == null || typeof a !== "object" || typeof b !== "object") return false;
    const aArr = Array.isArray(a);
    if (aArr !== Array.isArray(b)) return false;
    if (aArr) {
      if (a.length !== b.length) return false;
      for (let i = 0; i < a.length; i++) if (!same(a[i], b[i])) return false;
      return true;
    }
    const keysA = Object.keys(a), keysB = Object.keys(b);
    if (keysA.length !== keysB.length) return false;
    for (let i = 0; i < keysA.length; i++) {
      const k = keysA[i];
      if (!own(b, k) || !same(a[k], b[k])) return false;
    }
    return true;
  }
  function mergeAdds(kept, add) {
    if (!add.length) return kept;
    const merged = new Array(kept.length + add.length);
    let ki = 0, ai = 0, out = 0;
    while (ai < add.length) {
      const targetIndex = add[ai][0];
      while (out < targetIndex) merged[out++] = kept[ki++];
      merged[out++] = add[ai++][1];
    }
    while (ki < kept.length) merged[out++] = kept[ki++];
    return merged;
  }
  const identity = (row, field) => field === "items" ? row.stackKey || `${row.itemHrid}:${row.enhancementLevel}:${row.itemLocationHrid}:${row.id}`
    : field === "listings" ? String(row.id) : row[{ rooms: "houseRoomHrid", abilities: "abilityHrid", shrines: "guildBuffHrid" }[field]];
  function objectPatch(before, after) {
    return { set: Object.fromEntries(Object.entries(after).filter(([key, value]) => !own(before, key) || !same(before[key], value))),
      remove: Object.keys(before).filter(key => !own(after, key)) };
  }
  function arrayPatch(before, after, field) {
    if (!Array.isArray(before) || !Array.isArray(after)) return { full: after };
    const old = new Map(before.map((row, index) => [identity(row, field), index])), next = new Set(after.map(row => identity(row, field)));
    // Ambiguous identities must retain their full error semantics, including order.
    if (old.size !== before.length || next.size !== after.length) return { full: after };
    const remove = [], add = [];
    for (let i = 0; i < before.length; i++) if (!next.has(identity(before[i], field))) remove.push(i);
    for (let i = 0; i < after.length; i++) if (!old.has(identity(after[i], field))) add.push([i, after[i]]);
    const removed = new Set(remove), kept = remove.length ? before.filter((_, index) => !removed.has(index)) : before;
    const rebuilt = mergeAdds(kept, add);
    for (let i = 0; i < rebuilt.length; i++) if (identity(rebuilt[i], field) !== identity(after[i], field)) return { full: after };
    const update = [];
    for (let i = 0; i < after.length; i++) if (!same(rebuilt[i], after[i])) update.push([i, objectPatch(rebuilt[i], after[i])]);
    return { remove, add, update };
  }
  function makePatch(before, after) {
    return Object.fromEntries(fields.filter(field => own(after, field) && !same(before[field], after[field])).map(field =>
      [field, field === "quotes" ? objectPatch(before[field], after[field]) : arrayPatch(before[field], after[field], field)]));
  }
  function applyObject(before, patch) {
    if (!patch || !patch.set || typeof patch.set !== "object" || Array.isArray(patch.set) || !Array.isArray(patch.remove)
      || Object.keys(patch.set).some(key => ["__proto__", "constructor", "prototype"].includes(key))) throw new Error("资产增量字段无效");
    const result = { ...before, ...patch.set };
    for (const key of patch.remove) { if (typeof key !== "string" || !own(before, key)) throw new Error("资产增量删除字段无效"); delete result[key]; }
    return result;
  }
  function restoreContent(raw, base) {
    if (!raw || raw.encoding !== "delta-v1" || !base?.data || raw.baseId !== base.id || !Number.isSafeInteger(raw.depth) || raw.depth < 1 || raw.depth > maxDeltaDepth
      || raw.depth !== (base.depth || 0) + 1 || !raw.patch || typeof raw.patch !== "object" || Array.isArray(raw.patch)
      || ["schema", "server", "characterId", "rulesId"].some(key => raw[key] !== base.data[key])) throw new Error("资产增量链或角色、配置引用无效");
    const data = { ...base.data };
    for (const [field, patch] of Object.entries(raw.patch)) {
      if (!fields.includes(field)) throw new Error("资产增量包含未知字段");
      if (field === "quotes") { data[field] = applyObject(data[field], patch); continue; }
      if (own(patch, "full")) { data[field] = patch.full; continue; }
      if (!Array.isArray(data[field]) || !Array.isArray(patch.remove) || !Array.isArray(patch.add) || !Array.isArray(patch.update)) throw new Error("资产增量清单无效");
      const source = data[field], removed = new Set(patch.remove), changed = new Set();
      if (removed.size !== patch.remove.length || patch.remove.some(index => !Number.isSafeInteger(index) || index < 0 || index >= source.length)) throw new Error("资产增量移除位置无效");
      const kept = removed.size ? source.filter((_, index) => !removed.has(index)) : [...source];
      let last = -1;
      for (let ai = 0; ai < patch.add.length; ai++) {
        const pair = patch.add[ai];
        if (!Array.isArray(pair) || pair.length !== 2 || !Number.isSafeInteger(pair[0]) || pair[0] <= last || pair[0] > kept.length + ai) throw new Error("资产增量新增位置无效");
        last = pair[0];
      }
      const list = mergeAdds(kept, patch.add);
      for (const pair of patch.update) {
        if (!Array.isArray(pair) || pair.length !== 2 || !Number.isSafeInteger(pair[0]) || pair[0] < 0 || pair[0] >= list.length || changed.has(pair[0])) throw new Error("资产增量更新位置无效");
        changed.add(pair[0]); list[pair[0]] = applyObject(list[pair[0]], pair[1]);
      }
      data[field] = list;
    }
    return { id: raw.id, data, depth: raw.depth, checkpointAt: raw.checkpointAt };
  }
  function encodeContent(content, base, observedAt) {
    const full = { ...content, checkpointAt: observedAt };
    if (!base?.data || base.id === content.id || (base.depth || 0) >= maxDeltaDepth || observedAt - (base.checkpointAt || 0) >= 86400000
      || ["schema", "server", "characterId", "rulesId"].some(key => base.data[key] !== content.data[key])) return full;
    const delta = { id: content.id, encoding: "delta-v1", baseId: base.id, depth: (base.depth || 0) + 1, checkpointAt: base.checkpointAt,
      schema: content.data.schema, ...core.scope(content.data), rulesId: content.data.rulesId, patch: makePatch(base.data, content.data) };
    return JSON.stringify(delta).length < JSON.stringify(full).length * 0.8 ? delta : full;
  }
  function readContents(tx, records, done, fail, sharedCache = null) {
    const ids = [...new Set(records.filter(row => row.schema >= 3 || row.legacyContentId).map(row => row.contentId || row.legacyContentId))], contents = new Map(), waiting = new Map(), raw = new Map(), baseOf = new Map();
    contents.raw = raw;
    if (!ids.length) { done(contents); return; }
    let failed = false;
    const abort = error => { if (!failed) { failed = true; fail(error); } };
    function touchCache(id, value) {
      if (!sharedCache) return;
      sharedCache.delete(id);
      sharedCache.set(id, value);
      if (sharedCache.size > 128) sharedCache.delete(sharedCache.keys().next().value);
    }
    function load(id, path, callback) {
      if (failed) return;
      if (!/^[a-f0-9]{64}$/.test(id || "") || path.has(id) || path.size > maxDeltaDepth) { abort(new Error("资产增量循环、深度或内容引用无效")); return; }
      if (contents.has(id)) { callback(contents.get(id)); return; }
      if (sharedCache?.has(id)) {
        const cached = sharedCache.get(id);
        touchCache(id, cached);
        contents.set(id, cached);
        callback(cached);
        return;
      }
      if (waiting.has(id)) {
        let cur = id, depth = path.size;
        while (cur) {
          if (path.has(cur) || ++depth > maxDeltaDepth + 1) { abort(new Error("资产增量循环、深度或内容引用无效")); return; }
          cur = baseOf.get(cur);
        }
        waiting.get(id).push(callback);
        return;
      }
      waiting.set(id, [callback]);
      const request = tx.objectStore("contents").get(id);
      request.onsuccess = () => {
        if (failed) return;
        const value = request.result;
        if (!value) { abort(new Error("资产内容缺失，历史记录未被删除；请从备份恢复")); return; }
        raw.set(id, value);
        const finish = expanded => {
          contents.set(id, expanded);
          touchCache(id, expanded);
          const callbacks = waiting.get(id);
          waiting.delete(id);
          for (const next of callbacks) next(expanded);
        };
        if (value.encoding) {
          baseOf.set(id, value.baseId);
          const nextPath = new Set(path); nextPath.add(id);
          load(value.baseId, nextPath, base => { try { finish(restoreContent(value, base)); } catch (error) { abort(error); } });
        } else finish(value);
      };
    }
    let remaining = ids.length;
    const onOne = () => { if (!failed && --remaining === 0) done(contents); };
    for (let i = 0; i < ids.length; i++) load(ids[i], new Set(), onOne);
  }
  function summarize(record, config) {
    const valuation = core.evaluate(record, config, "native"), unpricedByCategory = Object.fromEntries(Object.keys(valuation.totals).map(key => [key, 0]));
    for (const line of valuation.lines) if (line.subtotal == null) unpricedByCategory[line.category]++;
    return { id: record.id, ...core.scope(record), schema: record.schema, rulesId: record.rulesId, observedAt: record.observedAt,
      version: summaryVersion, totals: valuation.totals, categoryComplete: valuation.categoryComplete, knownTotal: valuation.knownTotal,
      complete: valuation.complete, unpriced: valuation.unpriced, unpricedByCategory, stale: valuation.stale };
  }
  function writePrepared(tx, prepared, writtenContents = null, content = prepared.content) {
    tx.objectStore("rules").put(prepared.config);
    if (prepared.content && !writtenContents?.has(prepared.content.id)) {
      tx.objectStore("contents").put(content); writtenContents?.add(prepared.content.id);
    }
    tx.objectStore("snapshots").put(prepared.storedRecord || prepared.record);
    if ([2, 3, 4].includes(prepared.record.schema)) tx.objectStore("summaries").put(prepared.summary || summarize(prepared.record, prepared.config.data));
  }
  function savePrepared(db, prepared, importing = false, sampling = null) {
    if (sampling && (!Number.isFinite(sampling.intervalMs) || sampling.intervalMs < 60000)) throw new Error("无效的资产采样周期");
    return transaction(db, stores.filter(name => name !== "leases"), "readwrite", (tx, done, fail) => {
      const { record } = prepared;
      const heads = tx.objectStore("heads");
      const request = heads.get([record.server, record.characterId]);
      request.onsuccess = () => {
        const previous = request.result;
        const newer = !previous || record.observedAt > previous.observedAt || record.observedAt === previous.observedAt && record.id > previous.snapshotId;
        const changed = !previous || previous.fingerprint !== record.fingerprint;
        const checkpoint = !previous || record.observedAt - previous.checkpointAt >= 300000;
        // Imports preserve history; live stale observations never replace a newer head.
        // Check the durable checkpoint inside the write transaction: reloads and
        // competing clients cannot restart or bypass the sampling interval.
        const due = !previous || record.observedAt - previous.checkpointAt >= sampling?.intervalMs;
        const write = importing || newer && (sampling ? sampling.force || due : changed || checkpoint);
        const finish = content => {
          if (write) {
            writePrepared(tx, prepared, null, content);
            const meta = tx.objectStore("historyMeta").get([record.server, record.characterId]);
            // The count below is repaired from indexes after any legacy import.
            meta.onsuccess = () => { const value = meta.result; if (value?.complete) {
              const count = tx.objectStore("snapshots").index("scope").count([record.server, record.characterId]);
              count.onsuccess = () => tx.objectStore("historyMeta").put({ ...value, count: count.result });
            } };
          }
          if (newer && (!sampling || write)) heads.put({ server: record.server, characterId: record.characterId,
            snapshotId: write ? record.id : previous.snapshotId, fingerprint: record.fingerprint,
            observedAt: record.observedAt, checkpointAt: write ? record.observedAt : previous.checkpointAt });
          done({ saved: Boolean(write), latest: newer && (!sampling || Boolean(write)), id: write ? record.id : previous?.snapshotId, savedAt: write ? record.observedAt : previous?.checkpointAt });
        };
        if (!write || !prepared.content) { finish(prepared.content); return; }
        const existing = tx.objectStore("contents").get(prepared.content.id);
        existing.onsuccess = () => {
          if (existing.result) { finish(existing.result); return; }
          if (!previous) { finish(encodeContent(prepared.content, null, record.observedAt)); return; }
          const prior = tx.objectStore("snapshots").get(previous.snapshotId);
          prior.onsuccess = () => readContents(tx, prior.result ? [prior.result] : [], contents => {
            try { finish(encodeContent(prepared.content, contents.get(prior.result?.contentId), record.observedAt)); } catch (error) { fail(error); }
          }, fail);
        };
      };
    });
  }
  async function readLatest(db, owner) {
    core.scope(owner);
    return transaction(db, ["heads", "snapshots", "rules", "contents"], "readonly", (tx, done, fail) => {
      const head = tx.objectStore("heads").get([owner.server, owner.characterId]);
      head.onsuccess = () => {
        if (!head.result) return done(null);
        const snapshot = tx.objectStore("snapshots").get(head.result.snapshotId);
        snapshot.onsuccess = () => {
          if (!snapshot.result) return done(null);
          readContents(tx, [snapshot.result], contents => {
            let record;
            try { record = expand(snapshot.result, contents.get(snapshot.result.contentId)); } catch (error) { fail(error); return; }
            const config = tx.objectStore("rules").get(record.rulesId);
            config.onsuccess = () => done(config.result ? { snapshot: record, config: config.result.data, observedAt: head.result.observedAt } : null);
          }, fail);
        };
      };
    });
  }
  function readHistory(db, owner, options = {}) {
    if (options.summaries) return readSummaries(db, owner, options);
    core.scope(owner);
    // Read every saved sample; daily aggregation belongs only to daily statistics.
    // Resolve shared content once per history read; sampling timestamps stay distinct.
    return transaction(db, ["snapshots", "rules", "contents"], "readonly", (tx, done, fail) => {
      const selected = []; let first = null, count = 0, legacyCount = 0;
      const request = tx.objectStore("snapshots").index("scope").openCursor([owner.server, owner.characterId]);
      request.onsuccess = () => {
        const cursor = request.result;
        if (cursor) {
          const row = cursor.value; count++;
          if (![2, 3, 4].includes(row.schema)) { legacyCount++; cursor.continue(); return; }
          selected.push(row);
          if (!first || row.observedAt < first.observedAt || row.observedAt === first.observedAt && row.id < first.id) first = row;
          cursor.continue(); return;
        }
        selected.sort((a, b) => a.observedAt - b.observedAt || a.id.localeCompare(b.id));
        const configs = new Map();
        const ids = [...new Set([...selected, ...(first ? [first] : [])].map(row => row.rulesId))];
        const finish = () => readContents(tx, selected, contents => {
          try {
            const entries = selected.map(record => ({ snapshot: expand(record, contents.get(record.contentId)), config: configs.get(record.rulesId) || null }));
            done({ count, legacyCount, entries, first: entries[0] || null });
          } catch (error) { fail(error); }
        }, fail);
        if (!ids.length) return finish();
        for (const id of ids) {
          const rule = tx.objectStore("rules").get(id);
          rule.onsuccess = () => { configs.set(id, rule.result?.data || null); if (configs.size === ids.length) finish(); };
        }
      };
    });
  }
  function readSnapshot(db, owner, id) {
    core.scope(owner);
    return transaction(db, ["snapshots", "rules", "contents"], "readonly", (tx, done, fail) => {
      const request = tx.objectStore("snapshots").get(id);
      request.onsuccess = () => {
        const record = request.result;
        if (!record || record.server !== owner.server || record.characterId !== owner.characterId) { fail(new Error("历史记录不存在或不属于当前角色")); return; }
        readContents(tx, [record], contents => {
          try {
            const snapshot = expand(record, contents.get(record.contentId)), rule = tx.objectStore("rules").get(record.rulesId);
            rule.onsuccess = () => { if (!rule.result) fail(new Error("历史估值规则缺失")); else done({ snapshot, config: rule.result.data }); };
          } catch (error) { fail(error); }
        }, fail);
      };
    });
  }
  async function readSummaries(db, owner, options) {
    core.scope(owner);
    // Old records are indexed in bounded batches; the original rows remain immutable.
    const cancelled = () => { if (options.cancelled?.()) { const error = new Error("历史读取已取消"); error.name = "AbortError"; throw error; } };
    const cached = await transaction(db, ["summaries", "historyMeta"], "readonly", (tx, done) => {
      const summaries = tx.objectStore("summaries").index("scope").getAll([owner.server, owner.characterId]), meta = tx.objectStore("historyMeta").get([owner.server, owner.characterId]);
      let value = null;
      summaries.onsuccess = () => { value = summaries.result; if (meta.readyState === "done") done({ summaries: value, meta: meta.result }); };
      meta.onsuccess = () => { if (value) done({ summaries: value, meta: meta.result }); };
    });
    cancelled();
    const byId = new Map(cached.summaries.filter(row => row.version === summaryVersion).map(row => [row.id, row]));
    const result = (count, legacyCount, complete) => ({ summaries: [...byId.values()].sort((a, b) => a.observedAt - b.observedAt || a.id.localeCompare(b.id)), count, legacyCount, complete, entries: [] });
    if (cached.meta?.complete && byId.size + cached.meta.legacyCount === cached.meta.count) return result(cached.meta.count, cached.meta.legacyCount, true);
    let after = null, count = 0, legacyCount = 0, batches = 0;
    const rulesCache = new Map(), contentCache = new Map();
    if (byId.size) options.onProgress?.(result(cached.meta?.count || byId.size, cached.meta?.legacyCount || 0, false));
    for (;;) {
      cancelled();
      const batch = await transaction(db, ["snapshots", "contents", "rules"], "readonly", (tx, done, fail) => {
        const rows = [], index = tx.objectStore("snapshots").index("scopeTime");
        const range = root.IDBKeyRange.bound(after || [owner.server, owner.characterId, 0, ""], [owner.server, owner.characterId, Number.MAX_SAFE_INTEGER, "\uffff"], Boolean(after));
        const cursor = index.openCursor(range);
        const finish = () => {
          const missing = rows.filter(row => [2, 3, 4].includes(row.schema) && !byId.has(row.id));
          const missingRuleIds = [...new Set(missing.map(row => row.rulesId))].filter(id => !rulesCache.has(id));
          const expandRows = () => readContents(tx, missing, contents => {
            try { done({ rows, entries: missing.map(row => {
              if (!rulesCache.has(row.rulesId)) throw new Error("历史估值规则缺失");
              return { snapshot: expand(row, contents.get(row.contentId)), config: rulesCache.get(row.rulesId) };
            }) }); } catch (error) { fail(error); }
          }, fail, contentCache);
          if (!missingRuleIds.length) { expandRows(); return; }
          let remaining = missingRuleIds.length;
          for (const id of missingRuleIds) { const req = tx.objectStore("rules").get(id); req.onsuccess = () => {
            if (req.result) rulesCache.set(id, req.result.data);
            if (--remaining === 0) expandRows();
          }; }
        };
        cursor.onsuccess = () => { const c = cursor.result; if (!c || rows.length === 32) { finish(); return; } rows.push(c.value); after = c.key; c.continue(); };
      });
      cancelled();
      if (!batch.rows.length) break;
      count += batch.rows.length; legacyCount += batch.rows.filter(row => ![2, 3, 4].includes(row.schema)).length;
      const summaries = [];
      for (let index = 0; index < batch.entries.length; index++) {
        const entry = batch.entries[index], summary = summarize(entry.snapshot, entry.config); summaries.push(summary); byId.set(summary.id, summary);
        if (index % 8 === 7) { await pause(); cancelled(); }
      }
      if (summaries.length) await transaction(db, ["summaries"], "readwrite", (tx, done) => { for (const row of summaries) tx.objectStore("summaries").put(row); done(); });
      if (batches++ % 4 === 0) options.onProgress?.(result(count, legacyCount, false));
      await pause();
    }
    cancelled();
    // Serialize the final counts against concurrent captures/imports; incomplete
    // scans never certify a cache as complete.
    const meta = await transaction(db, ["snapshots", "summaries", "historyMeta"], "readwrite", (tx, done) => {
      const total = tx.objectStore("snapshots").index("scope").count([owner.server, owner.characterId]);
      const native = tx.objectStore("summaries").index("scope").count([owner.server, owner.characterId]);
      const finish = () => { if (total.readyState !== "done" || native.readyState !== "done") return;
        const value = { ...owner, count: total.result, legacyCount, complete: total.result === native.result + legacyCount };
        tx.objectStore("historyMeta").put(value); done(value);
      }; total.onsuccess = native.onsuccess = finish;
    });
    // Include samples written concurrently after the last scanned page.
    const final = await transaction(db, ["summaries"], "readonly", (tx, done) => { const req = tx.objectStore("summaries").index("scope").getAll([owner.server, owner.characterId]); req.onsuccess = () => done(req.result); });
    for (const row of final) if (row.version === summaryVersion) byId.set(row.id, row);
    return result(meta.count, meta.legacyCount, meta.complete);
  }
  function lease(db, owner, scope, now = Date.now(), release = false) {
    return transaction(db, ["leases"], "readwrite", (tx, done) => {
      core.scope(scope);
      const id = `collector:v1:${scope.server}:${scope.characterId}`;
      const store = tx.objectStore("leases"), request = store.get(id);
      request.onsuccess = () => {
        const prior = request.result;
        const allowed = !prior || prior.owner === owner || prior.until <= now || prior.until > now + 30000;
        if (allowed) store.put({ id, owner, until: release ? 0 : now + 12000 });
        done(allowed);
      };
    });
  }
  async function exportData(db, owner) {
    core.scope(owner);
    return transaction(db, ["snapshots", "rules", "contents"], "readonly", (tx, done, fail) => {
      const records = tx.objectStore("snapshots").index("scope").getAll([owner.server, owner.characterId], 10001);
      records.onsuccess = () => {
        if (records.result.length > 10000) { tx.abort(); return; }
        const configs = [], ids = [...new Set(records.result.map(row => row.rulesId))];
        const finish = () => readContents(tx, records.result, contents => {
          try {
            for (const record of records.result) expand(record, contents.get(record.contentId));
            done({ protocol: core.protocol, version: core.version, scope: core.scope(owner), exportedAt: Date.now(), rules: configs, snapshots: records.result, contents: [...contents.raw.values()] });
          } catch (error) { fail(error); }
        }, fail);
        if (!ids.length) return finish();
        for (const id of ids) { const request = tx.objectStore("rules").get(id); request.onsuccess = () => { configs.push(request.result); if (configs.length === ids.length) finish(); }; }
      };
    });
  }
  async function validateImport(data) {
    if (data?.protocol !== core.protocol || ![1, 2, 3, 4, 5, 6, 7].includes(data.version) || !Array.isArray(data.rules) || data.rules.length > 1000 || !Array.isArray(data.snapshots) || data.snapshots.length > 10000) throw new Error("不支持的资产备份格式或版本");
    if (data.version >= 3 && (!Array.isArray(data.contents) || data.contents.length > 10000)) throw new Error("不支持的共享资产内容格式或数量");
    const owner = core.scope(data.scope), configs = new Map(), contents = new Map(), prepared = [];
    const rawContents = new Map();
    for (const content of data.version >= 3 ? data.contents : []) {
      if (!content || !/^[a-f0-9]{64}$/.test(content.id || "") || rawContents.has(content.id) || content.encoding && data.version < 6) throw new Error("共享资产内容校验失败");
      rawContents.set(content.id, content);
    }
    async function resolve(id, path = new Set()) {
      if (path.has(id) || path.size > maxDeltaDepth) throw new Error("共享资产增量循环或过深");
      if (contents.has(id)) return contents.get(id);
      const raw = rawContents.get(id); if (!raw) throw new Error("共享资产内容缺失");
      const next = new Set(path); next.add(id);
      const content = raw.encoding ? restoreContent(raw, await resolve(raw.baseId, next)) : raw;
      if (!content.data || !(data.version >= 7 ? [1, 2, 3, 4] : [3, 4]).includes(content.data.schema) || content.data.server !== owner.server || content.data.characterId !== owner.characterId || await core.digest(content.data) !== id) throw new Error("共享资产内容校验失败");
      contents.set(id, content); return content;
    }
    for (const id of rawContents.keys()) await resolve(id);
    for (const rule of data.rules) {
      if (![1, 2, 3].includes(rule?.data?.schema) || rule?.data?.schema === 3 && data.version < 5) throw new Error("不支持的资产配置版本");
      const clean = core.rules(rule.data), id = await core.digest(clean);
      if (id !== rule.id) throw new Error("资产配置校验失败");
      configs.set(id, clean);
    }
    for (const snapshot of data.snapshots) {
      if (snapshot.schema > data.version || own(snapshot, "legacyContentId") && (data.version < 7 || snapshot.schema >= 3 || !/^[a-f0-9]{64}$/.test(snapshot.legacyContentId))) throw new Error("备份与快照版本不一致");
      if (snapshot.server !== owner.server || snapshot.characterId !== owner.characterId || !configs.has(snapshot.rulesId)) throw new Error("备份角色或配置引用不一致");
      const entry = await prepareRecord(expand(snapshot, contents.get(snapshot.contentId || snapshot.legacyContentId)), { id: snapshot.rulesId, data: configs.get(snapshot.rulesId) });
      if (entry.record.id !== snapshot.id || entry.record.fingerprint !== snapshot.fingerprint
        || snapshot.schema >= 3 && entry.content.id !== snapshot.contentId) throw new Error("资产快照校验失败");
      if ([2, 3, 4].includes(entry.record.schema)) entry.summary = summarize(entry.record, entry.config.data);
      prepared.push(entry);
      if (prepared.length % 16 === 0) await pause();
    }
    return { owner, prepared, contents: rawContents, expandedContents: contents };
  }
  async function compactBackup(data) {
    if (data?.compression || data?.snapshots?.some(record => own(record, "legacyContentId"))) throw new Error("请选择尚未压缩的资产备份");
    const { expandedContents } = await validateImport(data), contents = new Map(), expanded = new Map(), snapshots = [...data.snapshots];
    let base = null;
    const ordered = data.snapshots.map((record, index) => ({ record, index })).sort((a, b) => a.record.observedAt - b.record.observedAt || a.index - b.index);
    for (let index = 0; index < ordered.length; index++) {
      const { record, index: position } = ordered[index];
      let content;
      if (record.schema >= 3) content = expandedContents.get(record.contentId);
      else {
        const body = { schema: record.schema, ...core.scope(record), rulesId: record.rulesId };
        for (const field of fields) if (own(record, field)) body[field] = record[field];
        const id = await core.digest(body), header = { ...record };
        for (const field of fields) delete header[field];
        snapshots[position] = { ...header, legacyContentId: id }; content = { id, data: body };
      }
      if (!contents.has(content.id)) {
        const raw = encodeContent({ id: content.id, data: content.data }, base, record.observedAt);
        contents.set(content.id, raw); expanded.set(content.id, raw.encoding ? restoreContent(raw, base) : raw);
      }
      base = expanded.get(content.id);
      if (index % 16 === 15) await pause();
    }
    // Preserve even original contents that have no direct sampling reference.
    for (const [id, value] of expandedContents) if (!contents.has(id)) contents.set(id, { id, data: value.data });
    const originalContents = (data.contents || []).map(({ data: body, ...descriptor }) => descriptor);
    return { ...data, version: 7, snapshots, contents: [...contents.values()], compression: {
      encoding: "lossless-history-v1", sourceVersion: data.version, hadContents: own(data, "contents"), originalContents } };
  }
  async function restoreBackup(data) {
    const descriptor = data?.compression;
    if (data?.version !== 7 || descriptor?.encoding !== "lossless-history-v1" || ![1, 2, 3, 4, 5, 6, 7].includes(descriptor.sourceVersion)
      || typeof descriptor.hadContents !== "boolean" || !Array.isArray(descriptor.originalContents)) throw new Error("不支持的无损压缩备份描述");
    const { expandedContents } = await validateImport(data), { compression, ...restored } = data;
    restored.version = descriptor.sourceVersion;
    restored.snapshots = data.snapshots.map(record => record.schema < 3 && record.legacyContentId ? expand(record, expandedContents.get(record.legacyContentId)) : record);
    if (descriptor.hadContents) restored.contents = descriptor.originalContents.map(raw => {
      const content = expandedContents.get(raw.id); if (!content) throw new Error("原始共享内容缺失");
      return raw.encoding ? raw : { ...raw, data: content.data };
    });
    else delete restored.contents;
    return restored;
  }
  async function importData(db, data, prevalidated = null) {
    const { owner, prepared, contents, expandedContents } = prevalidated || await validateImport(data);
    const hasLegacy = prepared.some(entry => ![2, 3, 4].includes(entry.record.schema));
    // One atomic merge: failed import cannot leave half a history or a broken head.
    await transaction(db, stores.filter(name => name !== "leases"), "readwrite", (tx, done) => {
      for (const [id, content] of contents) {
        // Legacy transport content expands back to the original schema 1/2 row;
        // it must not leave unused copies in the live shared-content store.
        if (expandedContents.get(id).data.schema < 3) continue;
        const request = tx.objectStore("contents").get(id);
        request.onsuccess = () => { if (!request.result) tx.objectStore("contents").put(content); };
      }
      const key = [owner.server, owner.characterId];
      const metaReq = hasLegacy ? null : tx.objectStore("historyMeta").get(key);
      if (hasLegacy) tx.objectStore("historyMeta").delete(key);
      const request = tx.objectStore("heads").get(key);
      request.onsuccess = () => {
        let head = request.result; const writtenContents = new Set(contents.keys());
        for (const entry of prepared) {
          const { record } = entry;
          writePrepared(tx, entry, writtenContents);
          if (!head || record.observedAt > head.observedAt || record.observedAt === head.observedAt && record.id > head.snapshotId) head = {
            ...owner, snapshotId: record.id, fingerprint: record.fingerprint, observedAt: record.observedAt, checkpointAt: record.observedAt };
        }
        if (head) tx.objectStore("heads").put(head);
        if (hasLegacy) { done(prepared.length); return; }
        const total = tx.objectStore("snapshots").index("scope").count(key);
        const native = tx.objectStore("summaries").index("scope").count(key);
        const finalizeMeta = () => {
          if (metaReq.readyState !== "done" || total.readyState !== "done" || native.readyState !== "done") return;
          const prev = metaReq.result;
          const legacyCount = prev?.complete ? prev.legacyCount : 0;
          if ((prev?.complete || !prev) && total.result === native.result + legacyCount) {
            tx.objectStore("historyMeta").put({ ...owner, count: total.result, legacyCount, complete: true });
          } else {
            tx.objectStore("historyMeta").delete(key);
          }
          done(prepared.length);
        };
        metaReq.onsuccess = total.onsuccess = native.onsuccess = finalizeMeta;
      };
    });
    return { owner, count: prepared.length };
  }
  let connectionSeq = 0;
  function connect(onChange = () => {}) {
    const senderId = `store:${++connectionSeq}:${Math.random().toString(36).slice(2)}`;
    let channel = typeof root.BroadcastChannel === "function" ? new root.BroadcastChannel(channelName) : null;
    const receiveChannel = () => onChange(); // Hints carry no trusted records. Always reread IndexedDB.
    const receiveEvent = event => { if (event?.detail === senderId) return; onChange(); };
    if (channel) channel.onmessage = receiveChannel;
    root.document?.addEventListener(channelName, receiveEvent);
    return {
      announce() { channel?.postMessage({ version: 1 }); root.document?.dispatchEvent(new root.CustomEvent(channelName, { detail: senderId })); },
      close() { channel?.close(); channel = null; root.document?.removeEventListener(channelName, receiveEvent); }
    };
  }
  api.store = Object.freeze({ databaseName, dbVersion, stores, channelName, open, prepare, savePrepared, readLatest, readSnapshot, readHistory, summarize, encoding: Object.freeze({ encodeContent, restoreContent, maxDeltaDepth }), lease, exportData, validateImport, compactBackup, restoreBackup, importData, connect });
})(globalThis);


// ---- source/assets/sampling.js ----
(function initAssetSampling(root) {
  "use strict";
  const key = "mwi-assets:sampling:v1", defaultMinutes = 30;
  function valid(minutes) { return Number.isInteger(minutes) && minutes >= 1 && minutes <= 1440; }
  function read() {
    try {
      const value = JSON.parse(root.localStorage.getItem(key));
      return value?.version === 1 && valid(value.minutes) ? value.minutes : defaultMinutes;
    } catch (_) { return defaultMinutes; }
  }
  function save(minutes) {
    if (!valid(minutes)) throw new Error("请输入 1–1440 之间的整数分钟数。");
    root.localStorage.setItem(key, JSON.stringify({ version: 1, minutes }));
    return minutes;
  }
  root.MWILayuAssets.sampling = Object.freeze({ key, defaultMinutes, read, save });
})(globalThis);


// ---- source/assets/native-prices.js ----
(function initNativeAssetPrices(root) {
  "use strict";
  const api = root.MWILayuAssets;
  function normalize(data, expanded = false) {
    if (!Number.isSafeInteger(data?.marketValuesVersion) || data.marketValuesVersion <= 0 || !data.marketItemValues || typeof data.marketItemValues !== "object" || Array.isArray(data.marketItemValues)) throw new Error("官方市场价格格式无效");
    const values = {};
    for (const [slug, levels] of Object.entries(data.marketItemValues)) {
      const hrid = expanded ? slug : `/items/${slug}`;
      if (!/^\/items\/[a-z0-9_]+$/.test(hrid) || (expanded ? !levels || typeof levels !== "object" || Array.isArray(levels) : !Array.isArray(levels))) throw new Error("官方物品价格结构无效");
      for (const [level, price] of Object.entries(levels)) {
        if (!/^(?:[0-9]|1[0-9]|20)$/.test(level)) continue;
        if (typeof price === "number" && Number.isFinite(price) && price > 0 && price <= Number.MAX_SAFE_INTEGER) (values[hrid] ||= {})[level] = price;
      }
    }
    return { marketValuesVersion: data.marketValuesVersion, marketItemValues: values };
  }
  function samePrices(a, b) {
    if (a === b) return true;
    if (!a || !b) return false;
    const keysA = Object.keys(a), keysB = Object.keys(b);
    if (keysA.length !== keysB.length) return false;
    for (let i = 0; i < keysA.length; i++) {
      const hrid = keysA[i], la = a[hrid], lb = b[hrid];
      if (!lb) return false;
      const lkA = Object.keys(la), lkB = Object.keys(lb);
      if (lkA.length !== lkB.length) return false;
      for (let j = 0; j < lkA.length; j++) {
        const level = lkA[j];
        if (la[level] !== lb[level]) return false;
      }
    }
    return true;
  }
  function create({ storage = root.localStorage, decompress, fetch = root.fetch.bind(root), hostname = root.location.hostname, now = Date.now, onChange = () => {} } = {}) {
    if (!/^(?:www\.|test\.)?milkywayidle(?:cn)?\.com$/.test(hostname)) throw new Error("不支持的官方游戏域名");
    let data = null, observedAt = null, checkedAt = null, source = "", error = "", pending = null, rawCache = null, stopped = false;
    const url = `https://${hostname}/game_data/market_values.json`;
    function accept(next, origin) {
      if (data && next.marketValuesVersion < data.marketValuesVersion) return false;
      const at = now();
      checkedAt = at;
      if (data && next.marketValuesVersion === data.marketValuesVersion && samePrices(data.marketItemValues, next.marketItemValues)) {
        if (error) { error = ""; observedAt = at; source = origin; onChange(); }
        return true;
      }
      data = next; observedAt = at; source = origin; error = ""; onChange(); return true;
    }
    function readGameCache() {
      try {
        const raw = storage.getItem("marketItemValues");
        if (!raw || raw === rawCache) return;
        const parsed = JSON.parse(raw.trimStart().startsWith("{") ? raw : decompress?.(raw) || raw);
        const next = normalize(parsed, true);
        rawCache = raw; accept(next, "游戏原生缓存");
      } catch (_) { /* A malformed game cache must not replace the last validated API response. */ }
    }
    async function refresh() {
      if (stopped) return false;
      if (pending) return pending;
      readGameCache();
      const controller = new AbortController();
      const timeout = root.setTimeout(() => controller.abort(), 15000);
      pending = (async () => {
        try {
          const response = await fetch(url, { cache: "no-cache", credentials: "omit", signal: controller.signal });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const next = normalize(await response.json());
          if (!stopped && !accept(next, "游戏原生 API")) throw new Error("接口版本落后，保留较新价格");
          return !stopped;
        } catch (cause) { if (!stopped) { error = cause.message; onChange(); } return false; }
        finally { root.clearTimeout(timeout); pending = null; }
      })();
      return pending;
    }
    return { refresh, readGameCache, quote: item => data?.marketItemValues[item.itemHrid]?.[String(item.enhancementLevel || 0)] ?? null,
      checkedAt: () => checkedAt,
      state: () => ({ version: data?.marketValuesVersion ?? null, observedAt, source, error }), destroy() { stopped = true; } };
  }
  api.nativePrices = Object.freeze({ normalize, create });
})(globalThis);


// ---- source/vendor/lz-string.js ----
// Vendored dependency; provenance and license: docs/THIRD_PARTY_NOTICES.md
(function (root) {
  const module = { exports: {} };
  const exports = module.exports;
  const define = undefined;
var LZString=function(){var r=String.fromCharCode,o="ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=",n="ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+-$",e={};function t(r,o){if(!e[r]){e[r]={};for(var n=0;n<r.length;n++)e[r][r.charAt(n)]=n}return e[r][o]}var i={compressToBase64:function(r){if(null==r)return"";var n=i._compress(r,6,function(r){return o.charAt(r)});switch(n.length%4){default:case 0:return n;case 1:return n+"===";case 2:return n+"==";case 3:return n+"="}},decompressFromBase64:function(r){return null==r?"":""==r?null:i._decompress(r.length,32,function(n){return t(o,r.charAt(n))})},compressToUTF16:function(o){return null==o?"":i._compress(o,15,function(o){return r(o+32)})+" "},decompressFromUTF16:function(r){return null==r?"":""==r?null:i._decompress(r.length,16384,function(o){return r.charCodeAt(o)-32})},compressToUint8Array:function(r){for(var o=i.compress(r),n=new Uint8Array(2*o.length),e=0,t=o.length;e<t;e++){var s=o.charCodeAt(e);n[2*e]=s>>>8,n[2*e+1]=s%256}return n},decompressFromUint8Array:function(o){if(null==o)return i.decompress(o);for(var n=new Array(o.length/2),e=0,t=n.length;e<t;e++)n[e]=256*o[2*e]+o[2*e+1];var s=[];return n.forEach(function(o){s.push(r(o))}),i.decompress(s.join(""))},compressToEncodedURIComponent:function(r){return null==r?"":i._compress(r,6,function(r){return n.charAt(r)})},decompressFromEncodedURIComponent:function(r){return null==r?"":""==r?null:(r=r.replace(/ /g,"+"),i._decompress(r.length,32,function(o){return t(n,r.charAt(o))}))},compress:function(o){return i._compress(o,16,function(o){return r(o)})},_compress:function(r,o,n){if(null==r)return"";var e,t,i,s={},u={},a="",p="",c="",l=2,f=3,h=2,d=[],m=0,v=0;for(i=0;i<r.length;i+=1)if(a=r.charAt(i),Object.prototype.hasOwnProperty.call(s,a)||(s[a]=f++,u[a]=!0),p=c+a,Object.prototype.hasOwnProperty.call(s,p))c=p;else{if(Object.prototype.hasOwnProperty.call(u,c)){if(c.charCodeAt(0)<256){for(e=0;e<h;e++)m<<=1,v==o-1?(v=0,d.push(n(m)),m=0):v++;for(t=c.charCodeAt(0),e=0;e<8;e++)m=m<<1|1&t,v==o-1?(v=0,d.push(n(m)),m=0):v++,t>>=1}else{for(t=1,e=0;e<h;e++)m=m<<1|t,v==o-1?(v=0,d.push(n(m)),m=0):v++,t=0;for(t=c.charCodeAt(0),e=0;e<16;e++)m=m<<1|1&t,v==o-1?(v=0,d.push(n(m)),m=0):v++,t>>=1}0==--l&&(l=Math.pow(2,h),h++),delete u[c]}else for(t=s[c],e=0;e<h;e++)m=m<<1|1&t,v==o-1?(v=0,d.push(n(m)),m=0):v++,t>>=1;0==--l&&(l=Math.pow(2,h),h++),s[p]=f++,c=String(a)}if(""!==c){if(Object.prototype.hasOwnProperty.call(u,c)){if(c.charCodeAt(0)<256){for(e=0;e<h;e++)m<<=1,v==o-1?(v=0,d.push(n(m)),m=0):v++;for(t=c.charCodeAt(0),e=0;e<8;e++)m=m<<1|1&t,v==o-1?(v=0,d.push(n(m)),m=0):v++,t>>=1}else{for(t=1,e=0;e<h;e++)m=m<<1|t,v==o-1?(v=0,d.push(n(m)),m=0):v++,t=0;for(t=c.charCodeAt(0),e=0;e<16;e++)m=m<<1|1&t,v==o-1?(v=0,d.push(n(m)),m=0):v++,t>>=1}0==--l&&(l=Math.pow(2,h),h++),delete u[c]}else for(t=s[c],e=0;e<h;e++)m=m<<1|1&t,v==o-1?(v=0,d.push(n(m)),m=0):v++,t>>=1;0==--l&&(l=Math.pow(2,h),h++)}for(t=2,e=0;e<h;e++)m=m<<1|1&t,v==o-1?(v=0,d.push(n(m)),m=0):v++,t>>=1;for(;;){if(m<<=1,v==o-1){d.push(n(m));break}v++}return d.join("")},decompress:function(r){return null==r?"":""==r?null:i._decompress(r.length,32768,function(o){return r.charCodeAt(o)})},_decompress:function(o,n,e){var t,i,s,u,a,p,c,l=[],f=4,h=4,d=3,m="",v=[],g={val:e(0),position:n,index:1};for(t=0;t<3;t+=1)l[t]=t;for(s=0,a=Math.pow(2,2),p=1;p!=a;)u=g.val&g.position,g.position>>=1,0==g.position&&(g.position=n,g.val=e(g.index++)),s|=(u>0?1:0)*p,p<<=1;switch(s){case 0:for(s=0,a=Math.pow(2,8),p=1;p!=a;)u=g.val&g.position,g.position>>=1,0==g.position&&(g.position=n,g.val=e(g.index++)),s|=(u>0?1:0)*p,p<<=1;c=r(s);break;case 1:for(s=0,a=Math.pow(2,16),p=1;p!=a;)u=g.val&g.position,g.position>>=1,0==g.position&&(g.position=n,g.val=e(g.index++)),s|=(u>0?1:0)*p,p<<=1;c=r(s);break;case 2:return""}for(l[3]=c,i=c,v.push(c);;){if(g.index>o)return"";for(s=0,a=Math.pow(2,d),p=1;p!=a;)u=g.val&g.position,g.position>>=1,0==g.position&&(g.position=n,g.val=e(g.index++)),s|=(u>0?1:0)*p,p<<=1;switch(c=s){case 0:for(s=0,a=Math.pow(2,8),p=1;p!=a;)u=g.val&g.position,g.position>>=1,0==g.position&&(g.position=n,g.val=e(g.index++)),s|=(u>0?1:0)*p,p<<=1;l[h++]=r(s),c=h-1,f--;break;case 1:for(s=0,a=Math.pow(2,16),p=1;p!=a;)u=g.val&g.position,g.position>>=1,0==g.position&&(g.position=n,g.val=e(g.index++)),s|=(u>0?1:0)*p,p<<=1;l[h++]=r(s),c=h-1,f--;break;case 2:return v.join("")}if(0==f&&(f=Math.pow(2,d),d++),l[c])m=l[c];else{if(c!==h)return null;m=i+i.charAt(0)}v.push(m),l[h++]=i+m.charAt(0),i=m,0==--f&&(f=Math.pow(2,d),d++)}}};return i}();"function"==typeof define&&define.amd?define(function(){return LZString}):"undefined"!=typeof module&&null!=module?module.exports=LZString:"undefined"!=typeof angular&&null!=angular&&angular.module("LZString",[]).factory("LZString",function(){return LZString});
  (root.MWILayuAssetsPlugin = root.MWILayuAssetsPlugin || {}).wageLZ = module.exports;
})(globalThis);


// ---- source/runtime/game-bridge.js ----
(function initGameBridge(root) {
  "use strict";
  const app = root.MWILayuAssetsPlugin = root.MWILayuAssetsPlugin || {};
  const requestEvent = "mwi-assets:request:v1", responseEvent = "mwi-assets:response:v1";
  function officialCatalog() {
    const ITEM_HRID = /^\/items\/[a-z0-9_]+$/i;
    const MAX_WEBPACK_FACTORIES = 6000;
    const MAX_WEBPACK_CANDIDATES = 12;
    function normalizeItemHrid(value) {
      const key = String(value || "").trim();
      if (ITEM_HRID.test(key)) return key;
      return /^[a-z0-9_]+$/i.test(key) ? `/items/${key}` : null;
    }

    function cleanName(value) {
      return typeof value === "string" && value.trim() ? value.trim() : null;
    }

    function catalogFromItemNames(itemNames) {
      if (!itemNames || typeof itemNames !== "object" || Array.isArray(itemNames)) return Object.create(null);
      const names = Object.create(null);
      for (const [rawKey, rawName] of Object.entries(itemNames)) {
        const itemHrid = normalizeItemHrid(rawKey);
        const name = cleanName(rawName);
        if (itemHrid && name) names[itemHrid] = name;
      }
      return names;
    }

    function itemNameMapsFromI18n(root) {
      if (!root || typeof root !== "object") return [];
      const resourceRoots = [
        root.resources,
        root.options && root.options.resources,
        root.store && root.store.data,
        root.services && root.services.resourceStore && root.services.resourceStore.data,
        root.resourceStore && root.resourceStore.data,
        root.data,
        root
      ].filter((value) => value && typeof value === "object");
      const maps = [];
      for (const resources of resourceRoots) {
        for (const localeKey of ["zh", "zh-CN", "zh_CN", "zh-Hans", "zh-Hans-CN"]) {
          const locale = resources[localeKey];
          if (!locale || typeof locale !== "object") continue;
          const translation = locale.translation && typeof locale.translation === "object" ? locale.translation : locale;
          if (translation.itemNames && typeof translation.itemNames === "object") maps.push(translation.itemNames);
          if (locale.itemNames && typeof locale.itemNames === "object") maps.push(locale.itemNames);
        }
      }
      return maps;
    }

    function i18nVariants(candidate) {
      if (!candidate || typeof candidate !== "object") return [];
      return [
        candidate,
        candidate.i18n,
        candidate.i18next,
        candidate.value,
        candidate.value && candidate.value.i18n,
        candidate.context,
        candidate.context && candidate.context.i18n,
        candidate.props && candidate.props.i18n
      ].filter((value) => value && typeof value === "object");
    }

    function extractOfficialItemNameCatalog(roots) {
      const candidates = Array.isArray(roots) ? roots : [roots];
      const names = Object.create(null);
      for (const root of candidates) {
        for (const candidate of i18nVariants(root)) {
          for (const itemNames of itemNameMapsFromI18n(candidate)) {
            Object.assign(names, catalogFromItemNames(itemNames));
          }
        }
      }
      const entryCount = Object.keys(names).length;
      return { names, entryCount, valid: entryCount > 0 };
    }

    function webpackChunkEntries(pageWindow) {
      if (!pageWindow || typeof pageWindow !== "object") return [];
      const entries = [];
      try {
        for (const key of Object.getOwnPropertyNames(pageWindow)) {
          if (!/^webpack(?:jsonp|chunk)/i.test(key)) continue;
          let queue;
          try {
            queue = pageWindow[key];
          } catch (_) {
            continue;
          }
          if (!Array.isArray(queue)) continue;
          for (const entry of queue) {
            if (entry && entry[1] && typeof entry[1] === "object") entries.push(entry);
          }
        }
      } catch (_) {
        return [];
      }
      return entries;
    }

    function runWebpackLocaleFactory(factory) {
      const module = { exports: {} };
      const exports = module.exports;
      const webpackRequire = () => {
        throw new Error("The game locale module unexpectedly imported another module");
      };
      webpackRequire.r = (target) => Object.defineProperty(target, "__esModule", { value: true });
      webpackRequire.d = (target, nameOrDefinition, getter) => {
        const definition = typeof nameOrDefinition === "object" ? nameOrDefinition : { [nameOrDefinition]: getter };
        for (const [name, get] of Object.entries(definition)) {
          if (typeof get !== "function" || Object.hasOwn(target, name)) continue;
          Object.defineProperty(target, name, { enumerable: true, get });
        }
      };
      factory.call(exports, module, exports, webpackRequire);
      return module.exports && module.exports.default
        ? module.exports.default
        : exports && exports.default
          ? exports.default
          : module.exports;
    }

    function validLocaleResourceMap(value, prefix) {
      return Boolean(
        value &&
        typeof value === "object" &&
        !Array.isArray(value) &&
        Object.keys(value).some((key) => key.startsWith(prefix))
      );
    }

    function validGameLocaleResources(resources) {
      return Boolean(
        resources &&
        typeof resources === "object" &&
        validLocaleResourceMap(resources.itemNames, "/items/") &&
        validLocaleResourceMap(resources.actionNames, "/actions/") &&
        validLocaleResourceMap(resources.monsterNames, "/monsters/") &&
        validLocaleResourceMap(resources.abilityNames, "/abilities/")
      );
    }

    function extractWebpackItemNameCatalog(pageWindow) {
      const entries = webpackChunkEntries(pageWindow);
      if (!entries.length) return { names: Object.create(null), entryCount: 0, valid: false, source: "webpack-locale" };
      const pattern = /["']\.\/([^"'\\]+)\/index\.js["']\s*:\s*\[\s*(\d+)\s*,\s*(\d+)\s*\]/g;
      let expectedModuleId = null;
      const byId = new Map();
      const fallback = [];
      let scanned = 0;
      outer: for (const entry of entries) {
        for (const [moduleId, factory] of Object.entries(entry[1])) {
          if (typeof factory !== "function" || scanned >= MAX_WEBPACK_FACTORIES) continue;
          scanned += 1;
          if (expectedModuleId) {
            if (moduleId === expectedModuleId) {
              byId.set(moduleId, factory);
              break outer;
            }
            continue;
          }
          byId.set(moduleId, factory);
          let source;
          try {
            source = Function.prototype.toString.call(factory);
          } catch (_) {
            continue;
          }
          if (source.includes("./zh-TW/index.js")) {
            for (const match of source.matchAll(pattern)) {
              const locale = String(match[1] || "")
                .trim()
                .toLowerCase()
                .replaceAll("_", "-");
              if (locale === "zh" || locale === "zh-cn" || locale === "zh-hans" || locale.startsWith("zh-hans-"))
                expectedModuleId = String(match[2]);
            }
            if (expectedModuleId && byId.has(expectedModuleId)) break outer;
            continue;
          }
          if (
            fallback.length < MAX_WEBPACK_CANDIDATES &&
            source.includes("itemNames") &&
            source.includes("actionNames") &&
            source.includes("monsterNames") &&
            source.includes("abilityNames")
          )
            fallback.push(factory);
        }
      }
      const preferred = expectedModuleId && byId.has(expectedModuleId) ? [byId.get(expectedModuleId)] : [];
      for (const factory of [...preferred, ...fallback].slice(0, MAX_WEBPACK_CANDIDATES)) {
        try {
          const resources = runWebpackLocaleFactory(factory);
          if (!validGameLocaleResources(resources)) continue;
          const names = catalogFromItemNames(resources.itemNames);
          const entryCount = Object.keys(names).length;
          if (entryCount) return { names, entryCount, valid: true, source: "webpack-locale" };
        } catch (_) {
          // A changed or dependent game module is not a fatal localization failure.
        }
      }
      return { names: Object.create(null), entryCount: 0, valid: false, source: "webpack-locale" };
    }

    return { extractOfficialItemNameCatalog, extractWebpackItemNameCatalog };
  }

  function installer(options, catalogFactory) {
    if (window.__mwiAssetsBridgeV1) return;
    window.__mwiAssetsBridgeV1 = true;
    const catalog = catalogFactory();
    const CJK = /[\u3400-\u9fff]/;
    const validHrid = value => /^\/items\/[a-z0-9_]+$/.test(value || "");
    let cachedCatalog = Object.create(null), cachedCatalogCount = 0, lastWebpackRead = 0, webpackDone = false;
    let cachedFiber = null;
    function isLiveController(fiber) {
      const value = fiber?.stateNode?.state;
      return value?.character?.id && !value.isLoading && !value.isFullDisconnected && value.characterItemMap ? value : null;
    }
    function getControllerState() {
      if (cachedFiber) {
        let live = isLiveController(cachedFiber);
        if (live) return live;
        if (cachedFiber.alternate) {
          live = isLiveController(cachedFiber.alternate);
          if (live) { cachedFiber = cachedFiber.alternate; return live; }
        }
        cachedFiber = null;
      }
      const found = find(fiber => isLiveController(fiber) ? fiber : null, false);
      if (found) { cachedFiber = found; return found.stateNode.state; }
      return null;
    }
    function fibers(element) {
      if (!element) return [];
      return Object.getOwnPropertyNames(element)
        .filter((key) => /^__react(?:Fiber|Container|InternalInstance)\$/.test(key))
        .map((key) => element[key]);
    }
    function find(select, includeAlternates = true) {
      // The GamePage host's ancestors contain the live controller and locale provider.
      const hosts = window.document.querySelectorAll?.('[class*="GamePage_gamePage"]') || [];
      const seen = new Set();
      for (const host of [...hosts].slice(0, 4)) for (let fiber of fibers(host)) {
        for (let depth = 0; fiber && depth < 64; depth += 1, fiber = fiber.return) {
          if (seen.has(fiber)) break;
          seen.add(fiber);
          const result = select(fiber);
          if (result) return result;
        }
      }
      const element = window.document.getElementById("root");
      const pending = fibers(element);
      pending.push(element?._reactRootContainer, element?._reactRootContainer?._internalRoot);
      // Ancestor inspection must not prevent descending from the same root.
      seen.clear();
      const alternates = [];
      for (let inspected = 0; (pending.length || alternates.length) && inspected < 50000; inspected += 1) {
        const fiber = pending.length ? pending.pop() : alternates.pop();
        if (!fiber || typeof fiber !== "object" || seen.has(fiber)) continue;
        seen.add(fiber);
        const result = select(fiber);
        if (result) return result;
        // Search current roots first, then the compatibility alternate path used by the guild assistant.
        if (fiber.current) pending.push(fiber.current);
        if (fiber.stateNode?.current) pending.push(fiber.stateNode.current);
        if (includeAlternates && fiber.alternate) alternates.push(fiber.alternate);
        if (fiber.child) pending.push(fiber.child);
        if (fiber.sibling) pending.push(fiber.sibling);
      }
      return null;
    }
    function absorbNames(values) {
      if (!values || typeof values !== "object") return 0;
      let added = 0;
      for (const [rawKey, value] of Object.entries(values)) {
        if (typeof value !== "string" || !CJK.test(value)) continue;
        const hrid = rawKey.startsWith("/items/") ? rawKey : `/items/${rawKey}`;
        if (!validHrid(hrid)) continue;
        if (!(hrid in cachedCatalog)) cachedCatalogCount++;
        cachedCatalog[hrid] = value.slice(0, 160);
        added++;
      }
      return added;
    }
    function pickNames(hrids) {
      const names = {};
      for (let i = 0; i < hrids.length; i++) {
        const hrid = hrids[i];
        if (hrid in cachedCatalog) names[hrid] = cachedCatalog[hrid];
      }
      return names;
    }
    function allFound(hrids) {
      for (let i = 0; i < hrids.length; i++) if (!(hrids[i] in cachedCatalog)) return false;
      return true;
    }
    function namesFor(hrids) {
      if (cachedCatalogCount >= 50 || (cachedCatalogCount > 0 && allFound(hrids))) return pickNames(hrids);
      absorbNames(catalog.extractOfficialItemNameCatalog([window.i18next, window.i18n, window.mwi?.lang]).names);
      if (cachedCatalogCount >= 50 || allFound(hrids)) return pickNames(hrids);
      const visitedMaps = new Set();
      const locales = ["zh", "zh-CN", "zh_CN", "zh-Hans"];
      find((fiber) => {
        const props = [fiber.memoizedProps, fiber.pendingProps, fiber.memoizedState,
          fiber.stateNode?.state, fiber.stateNode?.props, fiber.stateNode];
        const freshProps = [];
        for (let i = 0; i < props.length; i++) {
          const item = props[i];
          if (item && typeof item === "object" && !visitedMaps.has(item)) {
            visitedMaps.add(item);
            freshProps.push(item);
          }
        }
        let added = 0;
        if (freshProps.length) {
          const extracted = catalog.extractOfficialItemNameCatalog(freshProps);
          if (extracted.valid) added += absorbNames(extracted.names);
          for (let i = 0; i < freshProps.length; i++) {
            const i18n = freshProps[i].i18n;
            if (!i18n || typeof i18n !== "object" || visitedMaps.has(i18n)) continue;
            visitedMaps.add(i18n);
            for (let j = 0; j < locales.length; j++) {
              const locale = locales[j];
              const resources = i18n.getResourceBundle?.(locale, "translation") ||
                i18n.services?.resourceStore?.data?.[locale]?.translation ||
                i18n.store?.data?.[locale]?.translation || i18n.options?.resources?.[locale]?.translation;
              const itemNames = resources?.itemNames;
              if (itemNames && typeof itemNames === "object" && !visitedMaps.has(itemNames)) {
                visitedMaps.add(itemNames);
                added += absorbNames(itemNames);
              }
            }
          }
        }
        return added > 0 ? true : null;
      });
      if (!allFound(hrids) && cachedCatalogCount < 50 && !webpackDone) {
        if (!lastWebpackRead || Date.now() - lastWebpackRead > 60000) {
          lastWebpackRead = Date.now();
          const extracted = catalog.extractWebpackItemNameCatalog(window);
          if (extracted.valid && absorbNames(extracted.names) > 0) webpackDone = true;
        }
      }
      return pickNames(hrids);
    }
    window.document.addEventListener(options.requestEvent, event => {
      let request; try { request = JSON.parse(event.detail); } catch (_) { return; }
      if (typeof request?.requestId !== "string" || request.requestId.length > 128) return;
      let accepted = false, error = "invalid_request", assetState = null, names = {};
      try {
        if (request.action === "ping") accepted = true;
        else if (request.action === "asset-state") {
          // One controller read keeps items, orders and rooms in the same observation.
          const state = getControllerState();
          if (state) {
            const rows = value => value == null ? null : value instanceof Map ? [...value.entries()] : Object.entries(value);
            const pick = (value, keys) => Object.fromEntries(keys.filter(key => value?.[key] === null ||
              typeof value?.[key] === "boolean" || typeof value?.[key] === "number" && Number.isFinite(value[key]) ||
              typeof value?.[key] === "string" && value[key].length <= 200).map(key => [key, value[key]]));
            // Only this controller's current character/guild, never a viewed profile.
            const buffKeys = ["characterGuildBuffMap", "characterGuildBuffDict", "characterGuildBuffs", "characterGuildBuffLevelMap", "characterGuildBuffLevelDict",
              "guildBuffLevelMap", "guildBuffLevelDict", "guildBuffLevels", "guildBuffMap", "guildBuffDict"];
            let buffs = null;
            for (const source of [state, state.character, state.guild]) {
              if (!source) continue;
              const name = buffKeys.find(key => source[key] != null && typeof source[key] === "object");
              if (name) { buffs = source[name]; break; }
            }
            const levels = (source, hrid) => rows(source)?.map(([key, row]) => ({
              [hrid]: row?.[hrid] || row?.hrid || key, level: typeof row === "number" ? row : row?.level ?? row?.currentLevel
            })) ?? null;
            assetState = {
              characterId: state.character.id, observedAt: Date.now(),
              abilities: levels(state.characterAbilityMap ?? state.characterAbilityDict ?? state.characterAbilities, "abilityHrid"),
              shrines: buffs == null && (state.character.guildId === null || state.character.guildId === 0) ? [] : levels(buffs, "guildBuffHrid"),
              items: rows(state.characterItemMap)?.map(([key, item]) => ({ ...pick(item,
                ["id", "itemHrid", "itemLocationHrid", "enhancementLevel", "count"]), stackKey: String(key).slice(0, 200) })) ?? null,
              rooms: rows(state.characterHouseRoomDict ?? state.characterHouseRoomMap)?.map(([key, room]) => ({
                houseRoomHrid: room.houseRoomHrid || key, level: room.level })) ?? null,
              listings: rows(state.myMarketListingMap)?.map(([, listing]) => pick(listing,
                ["id", "itemHrid", "enhancementLevel", "isSell", "status", "price", "workingPrice", "coinsAvailable",
                  "orderQuantity", "filledQuantity", "unclaimedItemCount", "unclaimedCoinCount", "createdTimestamp", "updatedAt"])) ?? null
            };
            accepted = true;
          } else error = "asset_state_missing";

        } else if (request.action === "names" && Array.isArray(request.hrids) && request.hrids.length <= 1000) {
          const hrids = [...new Set(request.hrids.filter(validHrid))]; names = hrids.length ? namesFor(hrids) : {}; accepted = true;
        }
      } catch (_) { accepted = false; error = "page_error"; }
      window.document.dispatchEvent(new CustomEvent(options.responseEvent, { detail: JSON.stringify({ requestId: request.requestId, accepted, error: accepted ? "" : error, assetState, names }) }));
    });
  }
  let sequence = 0, listening = false;
  const pendingRequests = new Map();
  function onResponse(event) {
    let value;
    try { value = JSON.parse(event.detail); } catch (_) { return; }
    const finish = value && typeof value.requestId === "string" ? pendingRequests.get(value.requestId) : null;
    if (finish) finish(value);
  }
  function request(payload, timeoutMs = 1500) {
    if (!listening) {
      root.document.addEventListener(responseEvent, onResponse);
      listening = true;
    }
    const requestId = `assets:${Date.now()}:${++sequence}`;
    return new Promise(resolve => {
      let timer;
      const finish = value => {
        if (!pendingRequests.delete(requestId)) return;
        root.clearTimeout(timer);
        resolve(value);
      };
      pendingRequests.set(requestId, finish);
      timer = root.setTimeout(() => finish({ accepted: false, error: "bridge_timeout" }), timeoutMs);
      root.document.dispatchEvent(new root.CustomEvent(requestEvent, { detail: JSON.stringify({ ...payload, requestId }) }));
    });
  }
  const source = () => `;(${installer.toString()})(${JSON.stringify({ requestEvent, responseEvent })},${officialCatalog.toString()});`;
  async function inject() {
    if ((await request({ action: "ping" }, 80)).accepted) return;
    const textContent = source();
    if (typeof GM_addElement === "function") GM_addElement("script", { textContent });
    else { const script = root.document.createElement("script"); script.textContent = textContent; (root.document.head || root.document.documentElement).append(script); script.remove(); }
  }
  app.gameBridge = Object.freeze({ source, inject, request, itemNames: async hrids => (await request({ action: "names", hrids })).names || {} });
})(globalThis);


// ---- source/ui/item-ui.js ----
(function initItemUI(root) {
  "use strict";
  const app = (root.MWILayuAssetsPlugin = root.MWILayuAssetsPlugin || {});
  const validItemRe = /^\/items\/[a-z0-9_]+$/;
  function icon(itemHrid, spriteBase) {
    const svg = root.document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.classList.add("mwi-assets-item-icon"); svg.setAttribute("viewBox", "0 0 50 50");
    svg.setAttribute("aria-hidden", "true"); svg.setAttribute("focusable", "false");
    svg.dataset.itemHrid = itemHrid;
    if (spriteBase && validItemRe.test(itemHrid)) {
      const use = root.document.createElementNS(svg.namespaceURI, "use");
      use.setAttribute("href", `${spriteBase}#${itemHrid.slice(7)}`); svg.append(use);
    } else {
      svg.classList.add("mwi-assets-item-icon-pending");
      const path = root.document.createElementNS(svg.namespaceURI, "path");
      path.setAttribute("d", "M10 10H40V40H10Z"); path.setAttribute("fill", "none");
      path.setAttribute("stroke", "currentColor"); path.setAttribute("stroke-width", "2"); path.setAttribute("stroke-dasharray", "4 4");
      svg.append(path);
    }
    return svg;
  }
  function identity(item, spriteBase, label = item.name) {
    const el = root.document.createElement("span"); el.className = "mwi-assets-item-label";
    el.dataset.itemHrid = item.itemHrid;
    const name = root.document.createElement("span"); name.className = "mwi-assets-item-name"; name.textContent = label;
    el.append(icon(item.itemHrid, spriteBase), name); el.title = label;
    return el;
  }
  app.itemUI = Object.freeze({ icon, identity });
})(globalThis);


// ---- source/ui/sidebar-integration.js ----
// Generated from the planning assistant's control/shared/sidebar-integration.js by scripts/sync-plugin-shared-modules.mjs.
(function initSidebarIntegration(root) {
  "use strict";

  const app = (root.MWILayuAssetsPlugin = root.MWILayuAssetsPlugin || {});
  const SIDEBAR_LABELS = Object.freeze({
    zh: Object.freeze([
      "库存",
      "装备",
      "技能",
      "护符",
      "配装",
      "房屋",
      "收获",
      "护身符",
      "符咒",
      "符石",
      "庫存",
      "裝備",
      "護符",
      "護身符",
      "配裝",
      "收穫",
    ]),
    en: Object.freeze([
      "Inventory",
      "Equipment",
      "Abilities",
      "Talismans",
      "Loadouts",
      "Loadout",
      "Skills",
      "House",
      "Harvest",
      "Gathering",
    ]),
  });
  const OTHER_LOCALE_LABELS = Object.freeze([
    "Inventario",
    "Equipo",
    "Habilidades",
    "Casa",
    "Equipamientos",
    "Inventaire",
    "Équipement",
    "Capacités",
    "Maison",
    "Tenues",
    "所持品",
    "装備",
    "アビリティ",
    "ハウス",
    "ロードアウト",
    "인벤토리",
    "장비",
    "어빌리티",
    "하우스",
    "로드아웃",
    "Inventário",
    "Equipamento",
    "Técnicas",
    "Инвентарь",
    "Снаряжение",
    "Умения",
    "Дом",
    "Сборки",
  ]);
  const EXPECTED_LABELS = new Set([
    ...SIDEBAR_LABELS.zh,
    ...SIDEBAR_LABELS.en,
    ...OTHER_LOCALE_LABELS,
  ]);
  const SIDEBAR_ACTIVATION_EVENT = "mwi:sidebar-plugin-activated";
  const SIDEBAR_ANCHOR_SELECTOR =
    '[class*="CharacterManagement_"], [class*="tabPanelsContainer"], [role="tablist"], .MuiTabs-flexContainer, [class*="TabsComponent_"]';

  function createActivationCoordinator(options = {}) {
    const eventTarget = options.eventTarget;
    const CustomEventConstructor = options.CustomEvent;
    const owner = String(options.owner || "").trim();
    const onDeactivate =
      typeof options.onDeactivate === "function"
        ? options.onDeactivate
        : () => {};
    let started = false;

    function handleActivation(event) {
      const activeOwner = typeof event?.detail === "string" ? event.detail : "";
      if (activeOwner && activeOwner !== owner) onDeactivate(activeOwner);
    }

    function start() {
      if (started) return true;
      if (!owner || typeof eventTarget?.addEventListener !== "function")
        return false;
      eventTarget.addEventListener(SIDEBAR_ACTIVATION_EVENT, handleActivation);
      started = true;
      return true;
    }

    function announce() {
      if (!started) start();
      if (
        !started ||
        typeof eventTarget?.dispatchEvent !== "function" ||
        typeof CustomEventConstructor !== "function"
      ) {
        return false;
      }
      eventTarget.dispatchEvent(
        new CustomEventConstructor(SIDEBAR_ACTIVATION_EVENT, { detail: owner }),
      );
      return true;
    }

    function destroy() {
      if (!started) return;
      eventTarget.removeEventListener(
        SIDEBAR_ACTIVATION_EVENT,
        handleActivation,
      );
      started = false;
    }

    return Object.freeze({ start, announce, destroy });
  }

  function createDocumentActivationCoordinator(windowRef, owner, onDeactivate) {
    const coordinator = createActivationCoordinator({
      eventTarget: windowRef?.document,
      CustomEvent: windowRef?.CustomEvent,
      owner,
      onDeactivate,
    });
    coordinator.start();
    return coordinator;
  }

  function extractTabText(node) {
    if (!node) return "";
    if (node.childNodes && node.childNodes.length) {
      let text = "";
      for (let i = 0; i < node.childNodes.length; i += 1) {
        const child = node.childNodes[i];
        if (child.nodeType === 3) {
          text += child.nodeValue || "";
        } else if (child.nodeType === 1) {
          const cls = String(child.className || "");
          if (
            /(?:MuiBadge-badge|TabsComponent_badgeGroup|BadgeChip)/i.test(cls)
          )
            continue;
          text += extractTabText(child);
        }
      }
      return text;
    }
    return String(node.textContent ?? node.innerText ?? "");
  }

  function normalizedLabel(element) {
    const raw = extractTabText(element).replace(/\s+/g, " ").trim();
    return raw.replace(/\s*\d+\+?$/, "").trim() || raw;
  }

  function isCharacterManagementTabBar(tabBar) {
    let node = tabBar?.parentElement;
    for (let depth = 0; depth < 12 && node; depth += 1) {
      const cls = String(node.className || "");
      if (
        /tabPanelsContainer/.test(cls) ||
        /^(BODY|HTML|MAIN)$/.test(node.tagName || "")
      )
        return false;
      if (/CharacterManagement_/.test(cls)) return true;
      node = node.parentElement;
    }
    return false;
  }

  function isTabLikeElement(element) {
    return (
      element?.tagName === "BUTTON" ||
      element?.getAttribute?.("role") === "tab" ||
      /MuiTab-root/.test(String(element?.className || ""))
    );
  }

  function sidebarLocale(labels) {
    const counts = { zh: 0, en: 0 };
    for (const label of Array.isArray(labels) ? labels : []) {
      if (SIDEBAR_LABELS.zh.includes(label)) counts.zh += 1;
      else if (SIDEBAR_LABELS.en.includes(label)) counts.en += 1;
    }
    if (counts.zh === counts.en) return null;
    return counts.zh > counts.en ? "zh" : "en";
  }

  function findPanelHost(tabBar) {
    let branch = tabBar;
    for (let depth = 0; depth < 12; depth += 1) {
      const parent = branch?.parentElement;
      if (!parent || /^(BODY|HTML|MAIN)$/.test(parent.tagName || ""))
        return null;
      if (/tabPanelsContainer/.test(String(parent.className))) return null;
      let match = null;
      let count = 0;
      const children = parent.children;
      if (children) {
        for (let i = 0; i < children.length; i += 1) {
          const node = children[i];
          if (
            node !== branch &&
            /tabPanelsContainer/.test(String(node.className))
          ) {
            match = node;
            count += 1;
            if (count > 1) return null;
          }
        }
      }
      if (count === 1) return match;
      branch = parent;
    }
    return null;
  }

  function evaluateSidebarCandidate(candidate, preferredLanguage) {
    const children = candidate?.children;
    const inCharacterManagement = isCharacterManagementTabBar(candidate);
    const minChildren = inCharacterManagement ? 3 : 4;
    if (!children || children.length < minChildren) return null;
    const recognized = [];
    let tabLikeCount = 0;
    let firstTabLike = null;
    for (let i = 0; i < children.length; i += 1) {
      const element = children[i];
      if (isTabLikeElement(element)) {
        tabLikeCount += 1;
        if (!firstTabLike) firstTabLike = element;
      }
      const label = normalizedLabel(element);
      if (EXPECTED_LABELS.has(label)) recognized.push({ element, label });
    }
    if (
      recognized.length < 4 &&
      !(inCharacterManagement && (recognized.length >= 2 || tabLikeCount >= 3))
    ) {
      return null;
    }
    const detectedLanguage = sidebarLocale(recognized.map((tab) => tab.label));
    const prototypeLabels =
      (detectedLanguage || preferredLanguage) === "en"
        ? ["Inventory", "库存", "庫存"]
        : ["库存", "庫存", "Inventory"];
    const prototype =
      recognized.find((tab) => prototypeLabels.includes(tab.label)) ||
      recognized[0];
    const tabPrototype = prototype?.element || firstTabLike || children[0];
    if (!tabPrototype) return null;
    const panelHost = findPanelHost(candidate);
    if (!panelHost) return null;
    const rect =
      typeof candidate.getBoundingClientRect === "function"
        ? candidate.getBoundingClientRect()
        : { width: 0, height: 0 };
    const visible =
      candidate.isConnected !== false && rect.width > 0 && rect.height > 0;
    return {
      tabBar: candidate,
      tabPrototype,
      panelHost,
      detectedLanguage,
      score:
        (visible ? 1000 : 0) +
        (inCharacterManagement ? 100 : 0) +
        recognized.length,
    };
  }

  function findSidebarIntegration(documentRef, preferredLanguage) {
    if (
      !documentRef ||
      (typeof documentRef.querySelectorAll !== "function" &&
        typeof documentRef.getElementsByTagName !== "function")
    ) {
      return null;
    }
    let best = null;
    const seen = new Set();
    const consider = (candidate) => {
      if (!candidate || seen.has(candidate)) return;
      seen.add(candidate);
      const integration = evaluateSidebarCandidate(
        candidate,
        preferredLanguage,
      );
      if (integration && (!best || integration.score > best.score))
        best = integration;
    };

    if (typeof documentRef.querySelectorAll === "function") {
      const anchors = documentRef.querySelectorAll(SIDEBAR_ANCHOR_SELECTOR);
      for (let i = 0; i < anchors.length; i += 1) {
        const anchor = anchors[i];
        consider(anchor);
        if (
          /tabPanelsContainer/.test(String(anchor.className)) &&
          anchor.parentElement
        ) {
          const siblings = anchor.parentElement.children;
          if (siblings) {
            for (let j = 0; j < siblings.length; j += 1) {
              const sibling = siblings[j];
              if (sibling === anchor) continue;
              consider(sibling);
              if (typeof sibling.getElementsByTagName === "function") {
                const subNodes = sibling.getElementsByTagName("*");
                for (let k = 0; k < subNodes.length; k += 1)
                  consider(subNodes[k]);
              }
            }
          }
        } else if (
          (!anchor.children || anchor.children.length < 4) &&
          typeof anchor.getElementsByTagName === "function"
        ) {
          const subNodes = anchor.getElementsByTagName("*");
          for (let k = 0; k < subNodes.length; k += 1) consider(subNodes[k]);
        }
      }
      if (best) return best;
    }

    if (typeof documentRef.getElementsByTagName === "function") {
      const all = documentRef.getElementsByTagName("*");
      for (let i = 0; i < all.length; i += 1) {
        const candidate = all[i];
        if (!candidate?.children || candidate.children.length < 3) continue;
        consider(candidate);
      }
    }
    return best;
  }

  // cloneNode copies our markers into foreign tabs. A foreign identity always
  // wins; this plugin's existing tabs and panel roots have no ID.
  function hasForeignIdentity(node) {
    return Boolean(
      node?.id ||
      node?.dataset?.mwitoolsCharacterTab === "true" ||
      node?.dataset?.mwiCreditTab === "true" ||
      node?.hasAttribute?.("data-mooncake-enhancement-tab-button"),
    );
  }

  function isOwnedTab(node) {
    return node?.dataset?.mwiGitTab === "true" && !hasForeignIdentity(node);
  }

  function isOwnedPanel(node) {
    return Boolean(
      node?.classList?.contains?.("mwi-git-panel") && !hasForeignIdentity(node),
    );
  }

  function suppressStaleMounts(
    found,
    currentTab,
    currentPanel,
    ownsTab = isOwnedTab,
    ownsPanel = isOwnedPanel,
  ) {
    let staleTabWasSelected = false;
    const tabChildren = found?.tabBar?.children;
    if (tabChildren) {
      for (let i = 0; i < tabChildren.length; i += 1) {
        const candidate = tabChildren[i];
        if (candidate === currentTab || !ownsTab(candidate)) continue;
        if (candidate.dataset.mwiGitSuperseded === "true" && candidate.hidden)
          continue;
        staleTabWasSelected ||=
          !candidate.hidden &&
          (candidate.classList?.contains?.("Mui-selected") ||
            candidate.getAttribute?.("aria-selected") === "true");
        candidate.classList?.remove?.("Mui-selected");
        candidate.setAttribute?.("aria-selected", "false");
        candidate.setAttribute?.("aria-hidden", "true");
        candidate.setAttribute?.("tabindex", "-1");
        candidate.dataset.mwiGitSuperseded = "true";
        candidate.hidden = true;
      }
    }
    const panelChildren = found?.panelHost?.children;
    if (panelChildren) {
      for (let i = 0; i < panelChildren.length; i += 1) {
        const candidate = panelChildren[i];
        if (candidate === currentPanel || !ownsPanel(candidate)) continue;
        if (candidate.dataset.mwiGitSuperseded === "true" && candidate.hidden)
          continue;
        candidate.setAttribute?.("aria-hidden", "true");
        candidate.dataset.mwiGitSuperseded = "true";
        candidate.hidden = true;
      }
    }
    return staleTabWasSelected;
  }

  function hasVisibleStaleMounts(
    found,
    currentTab,
    currentPanel,
    ownsTab = isOwnedTab,
    ownsPanel = isOwnedPanel,
  ) {
    const tabChildren = found?.tabBar?.children;
    if (tabChildren) {
      for (let i = 0; i < tabChildren.length; i += 1) {
        const candidate = tabChildren[i];
        if (candidate !== currentTab && ownsTab(candidate) && !candidate.hidden)
          return true;
      }
    }
    const panelChildren = found?.panelHost?.children;
    if (panelChildren) {
      for (let i = 0; i < panelChildren.length; i += 1) {
        const candidate = panelChildren[i];
        if (
          candidate !== currentPanel &&
          ownsPanel(candidate) &&
          !candidate.hidden
        )
          return true;
      }
    }
    return false;
  }

  function createController(options) {
    let panel = options.panel;
    const i18n = options.i18n;
    const ownsTab = options.isOwnedTab || isOwnedTab;
    const ownsPanel = options.isOwnedPanel || isOwnedPanel;
    const tabMarker = options.tabMarker || "mwiGitTab";
    let integration = null;
    let tab = null;
    const hiddenNodes = new Map();
    let observer = null;
    let scheduled = 0;
    let active = false;
    let destroyed = false;
    let started = false;
    let interval = null;
    let observedRoot = null;
    let observedTabBar = null;
    let observedPanelHost = null;
    let observedPanelEl = null;
    const activationCoordinator = createDocumentActivationCoordinator(
      root,
      options.owner || app.config.appId,
      hide,
    );

    function isPrimaryAction(event) {
      return !(
        event.button > 0 ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.shiftKey
      );
    }

    function isAvailable(candidate) {
      return (
        candidate?.matches?.('button,[role="tab"]') &&
        !candidate.closest('[hidden],[inert],[aria-hidden="true"]') &&
        !candidate.disabled &&
        candidate.getAttribute("aria-disabled") !== "true" &&
        candidate.getClientRects().length > 0
      );
    }

    // Release native content before another plugin stops a click at document
    // capture or the target. This also handles keyboard-generated clicks.
    function leaveForOtherTab(event) {
      if (!active || !isPrimaryAction(event)) return;
      const target =
        event.target?.nodeType === 1
          ? event.target
          : event.target?.parentElement;
      const children = integration?.tabBar?.children;
      if (!children) return;
      for (let i = 0; i < children.length; i += 1) {
        const node = children[i];
        if (node.contains(target)) {
          if (node !== tab && isAvailable(node)) hide();
          return;
        }
      }
    }

    function isSelected(node) {
      return (
        node?.getAttribute("aria-selected") === "true" ||
        node?.classList.contains("Mui-selected")
      );
    }

    function otherSelected(bar) {
      const children = bar?.children;
      if (!children) return false;
      for (let i = 0; i < children.length; i += 1) {
        const node = children[i];
        if (node !== tab && !node.hidden && isSelected(node)) return true;
      }
      return false;
    }

    function ownsSelection() {
      return (
        tab?.getAttribute("aria-selected") === "true" &&
        tab.classList.contains("Mui-selected")
      );
    }

    function captureSiblings() {
      const siblings = new Set(integration.panelHost.children);
      for (const [node, previous] of hiddenNodes) {
        if (siblings.has(node)) continue;
        restoreDisplay(node, previous);
        hiddenNodes.delete(node);
      }
      for (const node of siblings) {
        if (node === panel.element || hiddenNodes.has(node) || !node.style)
          continue;
        hiddenNodes.set(node, {
          value: node.style.getPropertyValue("display"),
          priority: node.style.getPropertyPriority("display"),
        });
        node.style.setProperty("display", "none", "important");
      }
    }

    function restoreDisplay(node, previous) {
      // Do not overwrite a later visibility decision made by another plugin.
      if (
        node.style.getPropertyValue("display") !== "none" ||
        node.style.getPropertyPriority("display") !== "important"
      )
        return;
      if (previous.value)
        node.style.setProperty("display", previous.value, previous.priority);
      else node.style.removeProperty("display");
    }

    function restoreHiddenNodes() {
      for (const [node, previous] of hiddenNodes)
        restoreDisplay(node, previous);
      hiddenNodes.clear();
    }

    function sync() {
      if (!active) return false;
      if (!ownsSelection() || otherSelected(integration?.tabBar)) {
        hide();
        return false;
      }
      captureSiblings();
      // Keep the same content, scroll and drafts after a delayed visibility write.
      for (const node of [integration.panelHost, panel.element]) {
        if (node.hidden) node.hidden = false;
        if (node.style.getPropertyValue("display") === "none")
          node.style.removeProperty("display");
      }
      return true;
    }

    function hide() {
      active = false;
      panel.hideNative();
      if (tab) {
        tab.classList.remove("Mui-selected");
        tab.setAttribute("aria-selected", "false");
      }
      restoreHiddenNodes();
    }

    function show(resume = false) {
      if (!integration || !tab?.isConnected || !panel.isNativeMounted())
        return false;
      if (active && sync()) return true;
      activationCoordinator.announce();
      hide();
      captureSiblings();
      const nativeTabs = integration.tabBar.children;
      if (nativeTabs) {
        for (let i = 0; i < nativeTabs.length; i += 1) {
          const nativeTab = nativeTabs[i];
          nativeTab.classList.remove("Mui-selected");
          nativeTab.setAttribute("aria-selected", "false");
        }
      }
      tab.classList.add("Mui-selected");
      tab.setAttribute("aria-selected", "true");
      active = true;
      if (resume && panel.resumeNative) panel.resumeNative();
      else panel.openNative();
      sync();
      return true;
    }

    function clearMount() {
      hide();
      tab?.remove();
      tab = null;
      integration = null;
      panel.restoreOverlay();
    }

    function mountedIn(found) {
      return Boolean(
        integration &&
        tab?.isConnected &&
        tab.parentElement === found.tabBar &&
        panel.isNativeMounted() &&
        panel.element.isConnected &&
        panel.element.parentElement === found.panelHost,
      );
    }

    function ensure() {
      if (destroyed) return false;
      if (
        active &&
        (otherSelected(integration?.tabBar) ||
          (tab?.isConnected && !ownsSelection()))
      )
        hide();
      const valid = Boolean(
        integration?.tabBar.isConnected &&
        integration.panelHost.isConnected &&
        integration.tabPrototype.parentElement === integration.tabBar &&
        findPanelHost(integration.tabBar) === integration.panelHost &&
        integration.tabBar.getBoundingClientRect().width > 0,
      );
      const found = valid
        ? integration
        : findSidebarIntegration(root.document, i18n.language);
      if (!found) return false;
      watch(found);
      const staleTabWasSelected = suppressStaleMounts(
        found,
        tab,
        panel.element,
        ownsTab,
        ownsPanel,
      );
      if (mountedIn(found)) {
        if (tab.textContent !== i18n.t("sidebar"))
          tab.textContent = i18n.t("sidebar");
        panel.disableFallback();
        if (staleTabWasSelected && !otherSelected(found.tabBar)) show();
        else if (active) sync();
        return true;
      }
      const resume = active;
      const reopen =
        (resume || staleTabWasSelected) && !otherSelected(found.tabBar);
      if (
        tab?.isConnected &&
        tab.parentElement === found.tabBar &&
        ownsTab(tab)
      ) {
        // MWITools may anchor P/L to Invite, so panel replacement must not move
        // or recreate the tab. Its document listeners retain this exact node.
        hide();
        integration = found;
        tab.textContent = i18n.t("sidebar");
        panel.mountNative(found.panelHost, hide);
        panel.disableFallback();
        if (reopen) show(resume);
        return true;
      }
      clearMount();
      integration = found;
      tab = root.document.createElement("button");
      tab.type = "button";
      tab.className = String(found.tabPrototype.className || "");
      tab.dataset[tabMarker] = "true";
      tab.classList.remove("Mui-selected");
      tab.setAttribute("aria-selected", "false");
      tab.setAttribute("role", "tab");
      tab.tabIndex = 0;
      tab.replaceChildren(root.document.createTextNode(i18n.t("sidebar")));
      const activate = (event) => {
        if (destroyed || !isPrimaryAction(event) || !isAvailable(tab)) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        show();
      };
      tab.addEventListener("click", activate, true);
      found.tabBar.append(tab);
      panel.mountNative(found.panelHost, hide);
      suppressStaleMounts(found, tab, panel.element, ownsTab, ownsPanel);
      panel.disableFallback();
      if (reopen) show(resume);
      return true;
    }

    function scheduleEnsure() {
      if (destroyed || scheduled) return;
      scheduled = root.setTimeout(() => {
        scheduled = 0;
        ensure();
      }, 75);
    }

    function isStrictlyInsidePanel(node) {
      return Boolean(
        panel?.element &&
        node &&
        node !== panel.element &&
        panel.element.contains?.(node),
      );
    }

    function relevantMutation(records) {
      if (integration && mountedIn(integration) && records?.length) {
        let allInsidePanel = true;
        for (let i = 0; i < records.length; i += 1) {
          const target = records[i].target;
          const node = target?.nodeType === 1 ? target : target?.parentElement;
          if (!isStrictlyInsidePanel(node)) {
            allInsidePanel = false;
            break;
          }
        }
        if (allInsidePanel) return false;
      }
      if (
        !integration ||
        !mountedIn(integration) ||
        hasVisibleStaleMounts(
          integration,
          tab,
          panel.element,
          ownsTab,
          ownsPanel,
        )
      )
        return true;
      if (!active || !records?.length) return false;
      for (let i = 0; i < records.length; i += 1) {
        const target = records[i].target;
        const node = target?.nodeType === 1 ? target : target?.parentElement;
        if (!node || isStrictlyInsidePanel(node)) continue;
        if (
          node === panel.element ||
          node === integration.panelHost ||
          node === integration.tabBar ||
          node === tab ||
          integration.tabBar.contains(node) ||
          node.contains?.(integration.tabBar)
        ) {
          return true;
        }
      }
      return false;
    }

    let reconciling = false;
    function watch(found) {
      if (!observer || reconciling) return;
      const nextRoot = root.document.documentElement || root.document;
      const nextTabBar = found?.tabBar || null;
      const nextPanelHost = found?.panelHost || null;
      const nextPanelEl = panel?.element || null;
      if (
        observedRoot === nextRoot &&
        observedTabBar === nextTabBar &&
        observedPanelHost === nextPanelHost &&
        observedPanelEl === nextPanelEl
      ) {
        return;
      }
      observedRoot = nextRoot;
      observedTabBar = nextTabBar;
      observedPanelHost = nextPanelHost;
      observedPanelEl = nextPanelEl;
      observer.disconnect();
      // Global child-list observation catches a replaced sidebar; attribute
      // observation stays scoped to tabBar, panelHost, and panel.element (no panel subtree).
      if (nextRoot)
        observer.observe(nextRoot, { childList: true, subtree: true });
      if (nextTabBar) {
        observer.observe(nextTabBar, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ["hidden", "style", "class", "aria-selected"],
        });
      }
      if (nextPanelHost) {
        observer.observe(nextPanelHost, {
          childList: true,
          attributes: true,
          attributeFilter: ["hidden", "style", "class"],
        });
      }
      if (nextPanelEl) {
        observer.observe(nextPanelEl, {
          attributes: true,
          attributeFilter: ["hidden", "style", "class"],
        });
      }
    }

    function start() {
      if (destroyed || started) return false;
      started = true;
      activationCoordinator.start();
      root.addEventListener?.("click", leaveForOtherTab, true);
      root.addEventListener?.("pageshow", scheduleEnsure);
      root.addEventListener?.("resize", scheduleEnsure, { passive: true });
      root.document.addEventListener?.("visibilitychange", scheduleEnsure);
      const mounted = ensure();
      if (!mounted) scheduleEnsure();
      if (typeof root.MutationObserver === "function") {
        observer = new root.MutationObserver((records) => {
          if (!relevantMutation(records) || destroyed) return;
          // Reconcile before paint; do not observe the display writes we own.
          observer.disconnect();
          reconciling = true;
          try {
            ensure();
          } finally {
            reconciling = false;
            observedRoot = null;
            observedTabBar = null;
            observedPanelHost = null;
            observedPanelEl = null;
            if (!destroyed) watch(integration);
          }
        });
        watch(integration);
      }
      // Timers can be suspended in background tabs; visibilitychange/pageshow
      // also recover immediately when the browser resumes the page.
      interval = root.setInterval(ensure, 3000);
      return mounted;
    }

    function open() {
      if (ensure()) return show();
      panel.enableFallback();
      panel.open();
      return false;
    }

    function destroy() {
      if (destroyed) return;
      destroyed = true;
      root.clearInterval(interval);
      if (scheduled) root.clearTimeout(scheduled);
      observer?.disconnect();
      observer = null;
      observedRoot = null;
      observedTabBar = null;
      observedPanelHost = null;
      observedPanelEl = null;
      activationCoordinator.destroy();
      root.removeEventListener?.("click", leaveForOtherTab, true);
      root.removeEventListener?.("pageshow", scheduleEnsure);
      root.removeEventListener?.("resize", scheduleEnsure);
      root.document.removeEventListener?.("visibilitychange", scheduleEnsure);
      clearMount();
    }

    function replacePanel(nextPanel) {
      if (destroyed || !nextPanel) return false;
      const reopen =
        active && ownsSelection() && !otherSelected(integration?.tabBar);
      hide();
      panel = nextPanel;
      const mounted = ensure();
      if (mounted && reopen) show();
      return mounted;
    }

    return Object.freeze({ start, ensure, open, hide, replacePanel, destroy });
  }

  app.sidebarIntegration = Object.freeze({
    SIDEBAR_LABELS,
    SIDEBAR_ACTIVATION_EVENT,
    normalizedLabel,
    sidebarLocale,
    findSidebarIntegration,
    hasForeignIdentity,
    isOwnedTab,
    isOwnedPanel,
    suppressStaleMounts,
    hasVisibleStaleMounts,
    createActivationCoordinator,
    createDocumentActivationCoordinator,
    createController,
  });
})(globalThis);


// ---- source/ui/styles.js ----
(function(root) {
  "use strict";
  const app = root.MWILayuAssetsPlugin;
  const categoryColors = Object.freeze({
    cash: "#dfc078",
    inventory: "#91aafd",
    equipped: "#b49bde",
    other: "#c798b8",
    market: "#6ed6a6",
    houses: "#d6a184",
    abilities: "#84c9d3",
    shrines: "#e4b16a"
  });
  const css = `.mwi-assets-panel {
 --assets-bg:#0f1214; --assets-header:#13171a; --assets-surface:#171c20; --assets-raised:#1f262b; --assets-line:#2c353b;
 --assets-text:#f2f6f4; --assets-muted:#b0c0ba; --assets-accent:#6ed6a6; --assets-unit:#a9c4ed;
 box-sizing:border-box; width:100%; min-width:0; max-width:100%; container:assets-workspace / inline-size; height:100%; min-height:600px;
 background:var(--assets-bg); color:var(--assets-text); font:15px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",sans-serif;
 display:flex; flex-direction:column; position:relative; overflow:hidden; isolation:isolate; color-scheme:dark; text-align:left;
}
.mwi-assets-panel *, .mwi-assets-panel *::before, .mwi-assets-panel *::after {box-sizing:border-box;}
.mwi-assets-panel[hidden], .mwi-assets-panel [hidden] {display:none!important;}
.mwi-assets-panel ::selection {background:#2d5442;color:#fff;}
.mwi-assets-panel * {scrollbar-color:#52645e var(--assets-bg);scrollbar-width:thin;}
.mwi-assets-panel button, .mwi-assets-panel input, .mwi-assets-panel textarea, .mwi-assets-panel select {font:inherit;color:inherit;}
.mwi-assets-panel button {border:1px solid var(--assets-line);background:var(--assets-raised);border-radius:8px;padding:7px 13px;font-size:14px;cursor:pointer;min-height:36px;transition:background .15s ease-out,color .15s ease-out,border-color .15s ease-out;}
.mwi-assets-panel button:hover {background:#29343a;border-color:#52645e;color:var(--assets-text);}
.mwi-assets-panel button:active {background:#32423c;}
.mwi-assets-panel button:disabled {opacity:.48;cursor:not-allowed;}
.mwi-assets-panel button[aria-pressed=true] {color:#b8f7d6;border-color:#457059;background:#1f392d;font-weight:600;}
.mwi-assets-panel :is(button,input,textarea,select,summary,[tabindex]):focus-visible {outline:2px solid var(--assets-accent);outline-offset:2px;}
.mwi-assets-panel input, .mwi-assets-panel textarea, .mwi-assets-panel select {background:var(--assets-bg);border:1px solid #4d5d63;border-radius:7px;padding:7px 11px;font-size:14px;min-height:36px;max-width:100%;caret-color:var(--assets-accent);}
.mwi-assets-panel input::placeholder, .mwi-assets-panel textarea::placeholder {color:#8fa19a;}
.mwi-assets-panel [aria-invalid=true] {border-color:#f09e9b!important;}
.mwi-assets-panel h2 {font-size:19px;line-height:1.35;margin:0;font-weight:650;letter-spacing:-.015em;}
.mwi-assets-panel h3 {font-size:16px;line-height:1.4;margin:0;font-weight:600;color:var(--assets-text);}
.mwi-assets-panel p {margin:6px 0;color:var(--assets-muted);max-width:74ch;}
.mwi-assets-panel p:empty, .mwi-assets-panel div[role=status]:empty {display:none;}
.mwi-assets-panel summary {cursor:pointer;color:var(--assets-muted);padding:8px 0;font-size:14px;user-select:none;}
.mwi-assets-panel summary:hover {color:var(--assets-text);}

/* Unified Game-Native Top Bar */
.mwi-assets-panel .asset-header {display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px 16px;padding:12px 22px 8px;background:var(--assets-header);flex-shrink:0;}
.mwi-assets-panel .asset-identity {display:flex;align-items:center;gap:10px;min-width:0;}
.mwi-assets-panel .asset-identity-copy {display:flex;align-items:center;gap:10px;flex-wrap:wrap;min-width:0;}
.mwi-assets-panel .asset-app-symbol {width:34px;height:34px;padding:7px;flex-shrink:0;border-radius:9px;background:#1c352b;color:var(--assets-accent);fill:none;stroke:currentColor;stroke-width:2.2;stroke-linecap:round;}
.mwi-assets-panel .asset-status {display:inline-flex;align-items:center;gap:6px;color:#bde0cf;background:#192823;border:1px solid #2f473e;border-radius:999px;padding:3px 11px;font-size:13px;line-height:1.45;overflow-wrap:anywhere;}
.mwi-assets-panel .asset-navigation {display:flex;flex-wrap:wrap;gap:6px;padding:2px 22px 11px;background:var(--assets-header);border-bottom:1px solid var(--assets-line);flex-shrink:0;}
.mwi-assets-panel .asset-navigation button {border:1px solid #222a2f;background:#0d1012;color:var(--assets-muted);padding:6px 14px;min-height:34px;font-size:14px;border-radius:8px;}
.mwi-assets-panel .asset-navigation button[aria-pressed=true] {color:#bcf7d8;background:#1e382c;border-color:#406853;font-weight:600;}
.mwi-assets-panel .asset-navigation button:hover {color:var(--assets-text);background:#1b2428;}
.mwi-assets-panel .asset-header-actions {display:flex;align-items:center;gap:10px;flex-shrink:0;}
.mwi-assets-panel .asset-refresh-btn {background:var(--assets-accent);color:#0b2217;border-color:transparent;font-weight:650;padding:7px 15px;min-height:36px;font-size:14px;}
.mwi-assets-panel .asset-refresh-btn:hover {background:#8ce4bb;color:#0b2217;border-color:transparent;}

/* Main Scrollable Body */
.mwi-assets-panel .asset-body {overflow:auto;min-height:0;flex:1;padding:18px 22px 26px;}
.mwi-assets-panel .asset-warning {color:#f2d699;background:#312618;border:1px solid #6b522e;padding:11px 14px;border-radius:8px;font-size:14px;white-space:pre-line;overflow-wrap:anywhere;margin:0 0 14px;max-width:none;}
.mwi-assets-panel .asset-empty {padding:22px 0;font-size:14px;}

/* Dual-Core Hero Cockpit */
.mwi-assets-panel .asset-overview {display:flex;flex-direction:column;gap:16px;min-width:0;}
.mwi-assets-panel .asset-hero-split {display:grid;grid-template-columns:minmax(0,1.25fr) minmax(0,1fr);gap:16px;align-items:stretch;}
.mwi-assets-panel .asset-hero-wealth {background:linear-gradient(145deg,#192823 0%,#161d20 58%,#171c20 100%);border:1px solid #335043;border-radius:12px;padding:18px 20px;display:flex;flex-direction:column;justify-content:space-between;gap:14px;min-width:0;}
.mwi-assets-panel .asset-wealth-top {display:grid;grid-template-columns:minmax(0,1.28fr) minmax(210px,1fr);gap:14px;align-items:start;}
.mwi-assets-panel .asset-metric {min-width:0;font-variant-numeric:tabular-nums;}
.mwi-assets-panel .asset-summary {display:flex;flex-direction:column;align-items:flex-start;min-width:0;}
.mwi-assets-panel .asset-summary h3, .mwi-assets-panel .asset-metric-label {display:flex;align-items:center;gap:7px;font-size:14px;line-height:1.4;font-weight:500;color:#c2d3cc;margin:0 0 6px;}
.mwi-assets-panel .asset-metric>strong {display:block;font-size:clamp(24px,2.6cqi,33px);line-height:1.32;letter-spacing:-.02em;font-weight:700;overflow-wrap:anywhere;max-width:100%;}
.mwi-assets-panel .asset-total {color:#f0fcf5;}
.mwi-assets-panel .asset-total-marked {padding-bottom:18px;}
.mwi-assets-panel .asset-total-separator {position:relative;display:inline-block;}
.mwi-assets-panel .asset-total-separator[data-unit]::after {content:attr(data-unit) / "";position:absolute;top:100%;left:50%;transform:translateX(-50%);color:var(--assets-unit);font-size:12px;font-weight:500;line-height:15px;letter-spacing:0;pointer-events:none;user-select:none;}
.mwi-assets-panel .asset-metric-scope {font-size:13px;color:var(--assets-muted);line-height:1.45;margin:6px 0 0;overflow-wrap:anywhere;}

/* Wallet Callout (Cash + Active Market / Unclaimed) */
.mwi-assets-panel .asset-wallet-card {background:#111619;border:1px solid #2b3b37;border-radius:10px;padding:12px 14px;display:flex;flex-direction:column;gap:8px;min-width:0;font-variant-numeric:tabular-nums;}
.mwi-assets-panel .asset-cash-summary {padding:0;border:0;background:transparent;}
.mwi-assets-panel .asset-cash-summary>strong {font-size:clamp(20px,2cqi,26px);color:#f7d98c;}
.mwi-assets-panel .asset-market-mini {border-top:1px solid #23302d;padding-top:8px;display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;font-size:13px;color:var(--assets-muted);}
.mwi-assets-panel .asset-market-mini button {border:0;background:transparent;padding:0;min-height:0;color:#9debc3;font-size:13px;font-weight:500;}
.mwi-assets-panel .asset-market-mini button:hover {text-decoration:underline;background:transparent;}
.mwi-assets-panel .asset-unclaimed-badge {color:#f7d58b;background:#342a17;border:1px solid #634f2a;padding:2px 7px;border-radius:5px;font-size:13px;font-weight:600;}

/* Liquid vs Sunk DNA Bar & Category Breakdown */
.mwi-assets-panel .asset-dna-section {border-top:1px solid #2a4037;padding-top:12px;display:flex;flex-direction:column;gap:10px;min-width:0;}
.mwi-assets-panel .asset-dna-summary {display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px 12px;font-size:13px;font-variant-numeric:tabular-nums;}
.mwi-assets-panel .asset-dna-liquid {color:#b8f5d6;font-weight:600;}
.mwi-assets-panel .asset-dna-sunk-label {color:var(--assets-muted);}
.mwi-assets-panel .asset-dna-track {height:12px;width:100%;border-radius:999px;background:#0c1012;border:1px solid #2a373c;padding:1px;display:flex;gap:1px;overflow:hidden;}
.mwi-assets-panel .asset-dna-seg {height:100%;min-width:2px;}
.mwi-assets-panel .asset-dna-seg-sunk {background-image:repeating-linear-gradient(-45deg,rgba(255,255,255,.2),rgba(255,255,255,.2) 3px,transparent 3px,transparent 6px);}
.mwi-assets-panel .asset-allocation {display:flex;align-items:center;justify-content:space-between;gap:8px 14px;flex-wrap:wrap;font-size:13px;color:var(--assets-muted);font-variant-numeric:tabular-nums;}
.mwi-assets-panel .asset-allocation-ring {width:44px;height:44px;border-radius:50%;display:grid;place-items:center;flex-shrink:0;background:var(--assets-line);}
.mwi-assets-panel .asset-allocation-hole {width:28px;height:28px;border-radius:50%;background:#171e20;}
.mwi-assets-panel .asset-allocation-label {display:flex;flex-direction:column;gap:1px;line-height:1.3;}
.mwi-assets-panel .asset-allocation-label strong {font-size:14px;font-weight:650;color:var(--assets-text);}
.mwi-assets-panel .asset-allocation-label span {font-size:13px;color:var(--assets-muted);}
.mwi-assets-panel .asset-allocation-meta {display:flex;align-items:center;gap:10px;min-width:0;}
.mwi-assets-panel .asset-allocation-largest {display:flex;align-items:baseline;gap:7px;flex-wrap:wrap;min-width:0;}
.mwi-assets-panel .asset-allocation-largest>span:first-child, .mwi-assets-panel .asset-allocation-largest small {font-size:13px;color:var(--assets-muted);}
.mwi-assets-panel .asset-allocation-largest>strong {font-size:14px;font-weight:650;color:var(--assets-text);}
.mwi-assets-panel .asset-allocation-percent {font-size:14px;font-weight:650;color:var(--category-color);}
.mwi-assets-panel .asset-distribution-list {display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px 10px;}
.mwi-assets-panel .asset-distribution-row {display:grid;grid-template-columns:minmax(0,1fr) auto auto;align-items:center;gap:4px 8px;width:100%;border:1px solid #222c30;border-radius:7px;background:rgba(15,19,22,.6);padding:7px 9px;min-height:36px;text-align:left;font-size:14px;font-variant-numeric:tabular-nums;}
.mwi-assets-panel .asset-distribution-row:hover {background:#23322d;border-color:#3a5449;}
.mwi-assets-panel .asset-distribution-row[data-zero="true"] {opacity:.58;}
.mwi-assets-panel .asset-distribution-name {display:flex;align-items:center;gap:7px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:500;}
.mwi-assets-panel .asset-distribution-name::before {content:"";width:8px;height:8px;border-radius:2px;flex-shrink:0;background:var(--category-color);}
.mwi-assets-panel .asset-distribution-row strong {font-weight:600;text-align:right;overflow-wrap:anywhere;min-width:0;}
.mwi-assets-panel .asset-share {text-align:right;color:var(--assets-muted);font-size:13px;min-width:44px;}
.mwi-assets-panel .asset-distribution-track {grid-column:1/-1;height:3px;border-radius:999px;background:#101518;overflow:hidden;}
.mwi-assets-panel .asset-distribution-track>span {display:block;height:100%;border-radius:999px;}

/* Right Hero Core: Farming Speedometer & Lens Switcher */
.mwi-assets-panel .asset-hero-lens {background:var(--assets-surface);border:1px solid var(--assets-line);border-radius:12px;padding:18px 20px;display:flex;flex-direction:column;justify-content:flex-start;gap:12px;min-width:0;}
.mwi-assets-panel .asset-lens-header {display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;}
.mwi-assets-panel .asset-lens-bar {display:flex;flex-wrap:wrap;gap:5px;padding:4px;background:#101417;border:1px solid #263036;border-radius:9px;}
.mwi-assets-panel .asset-lens-bar button {flex:1 1 auto;padding:6px 10px;min-height:34px;font-size:14px;border-color:transparent;background:transparent;color:var(--assets-muted);}
.mwi-assets-panel .asset-lens-bar button[aria-pressed=true] {background:#1e382c;border-color:#406853;color:#bcf7d8;font-weight:600;}
.mwi-assets-panel .asset-history-stats {display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;flex:1;align-items:stretch;}
.mwi-assets-panel .asset-history-stats .asset-metric {background:#12171a;border:1px solid #263036;border-radius:10px;padding:14px;display:flex;flex-direction:column;justify-content:space-between;}
.mwi-assets-panel .asset-history-stats .asset-metric>strong {font-size:clamp(20px,2cqi,26px);}
.mwi-assets-panel .asset-stat-badges {display:flex;align-items:center;flex-wrap:wrap;gap:6px;margin-top:8px;}
.mwi-assets-panel .asset-history-stats small {font-size:13px;font-weight:500;display:inline-block;padding:2px 7px;border-radius:5px;background:#21392d;color:#a6f0c9;}
.mwi-assets-panel .asset-history-stats small.asset-down {background:#3f2627;color:#f7b1ae;}
.mwi-assets-panel .asset-hourly-pill {font-size:13px;font-weight:500;color:#96ebd5;background:#172d2a;padding:2px 7px;border-radius:5px;}
.mwi-assets-panel .asset-hourly-pill.asset-down {color:#f7b1ae;background:#382325;}
.mwi-assets-panel .asset-up {color:var(--assets-accent);}
.mwi-assets-panel .asset-down {color:#f09e9b;}
.mwi-assets-panel .asset-analysis-strip {margin:0;min-width:0;}
.mwi-assets-panel .asset-analysis-filter {font-size:13px;border-top:1px solid #252f35;padding-top:4px;margin-top:6px;}
.mwi-assets-panel .asset-analysis-filter>summary {padding:4px 0;font-size:13px;color:#a5d1c0;}
.mwi-assets-panel .asset-analysis-choices {display:flex;flex-wrap:wrap;gap:8px 16px;border:0;margin:6px 0;padding:0;min-width:0;font-size:14px;}
.mwi-assets-panel .asset-analysis-choices legend {color:var(--assets-muted);margin-bottom:4px;font-size:13px;}
.mwi-assets-panel .asset-analysis-choices label {display:flex;align-items:center;gap:6px;min-height:32px;cursor:pointer;}
.mwi-assets-panel .asset-analysis-choices input {min-height:0;width:16px;height:16px;accent-color:var(--assets-accent);}
.mwi-assets-panel .asset-analysis-selection {font-size:13px;margin:6px 0 0;color:#a6cbbe;}

/* Full-Width Centerpiece Chart & Secondary Split Grid */
.mwi-assets-panel .asset-history {width:100%;padding:20px 22px;}
.mwi-assets-panel .asset-overview-grid {display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px;align-items:stretch;}
.mwi-assets-panel .asset-overview-lower {align-items:start;}
.mwi-assets-panel :is(.asset-history,.asset-ledger-card,.asset-holdings,.asset-notes-card,.asset-detail-view,.asset-progression-card,.asset-management-card,.asset-backup,.asset-docs-card) {background:var(--assets-surface);border:1px solid var(--assets-line);border-radius:12px;padding:18px 20px;min-width:0;}
.mwi-assets-panel .asset-history {padding:20px 22px;border-color:#334840;}
.mwi-assets-panel .asset-section-header {display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:12px;flex-wrap:wrap;}
.mwi-assets-panel .asset-section-header>button {border:0;min-height:30px;padding:0;background:transparent;color:#a4e8c4;font-size:14px;font-weight:500;white-space:nowrap;}
.mwi-assets-panel .asset-section-header>button:hover {text-decoration:underline;background:transparent;}

/* Chart Card & Promoted Mode Switcher (Full-Width Hero Scale) */
.mwi-assets-panel .asset-chart-header {display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px 16px;margin-bottom:10px;padding-bottom:10px;border-bottom:1px solid #252f35;}
.mwi-assets-panel .asset-chart-top {display:flex;align-items:center;gap:14px;flex-wrap:wrap;}
.mwi-assets-panel .asset-chart-top h3 {font-size:18px;font-weight:650;letter-spacing:-.01em;}
.mwi-assets-panel .asset-chart-modes {display:flex;flex-wrap:wrap;gap:4px;padding:3px;background:#101417;border:1px solid #283339;border-radius:8px;}
.mwi-assets-panel .asset-chart-modes button, .mwi-assets-panel .asset-chart-ranges button {font-size:14px;min-height:34px;padding:5px 12px;background:transparent;border-color:transparent;}
.mwi-assets-panel .asset-chart-modes button[aria-pressed=true], .mwi-assets-panel .asset-chart-ranges button[aria-pressed=true] {background:#1e382c;color:#bcf7d8;border-color:#406853;font-weight:600;}
.mwi-assets-panel .asset-history-toolbar {display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin:6px 0;}
.mwi-assets-panel .asset-history-toolbar label {display:flex;gap:7px;align-items:center;flex-wrap:wrap;font-size:14px;}
.mwi-assets-panel .asset-chart-ranges {margin:0;}
.mwi-assets-panel .asset-history-stage {position:relative;margin-top:6px;width:100%;}
.mwi-assets-panel .asset-history-chart {width:100%;height:420px;display:block;outline-offset:2px;touch-action:pan-y;cursor:crosshair;}
.mwi-assets-panel .asset-history-stage-categories .asset-history-chart {height:450px;}
.mwi-assets-panel .asset-history-tooltip {position:absolute;top:10px;z-index:2;width:max-content;max-width:calc(100% - 8px);padding:11px 14px;border:1px solid #52665f;border-radius:8px;background:#1c2924;box-shadow:0 8px 22px #0007;color:var(--assets-text);font-size:14px;line-height:1.65;font-variant-numeric:tabular-nums;pointer-events:none;}
.mwi-assets-panel .asset-history-tooltip-time {color:var(--assets-muted);margin-bottom:4px;}
.mwi-assets-panel .asset-history-tooltip-row {display:flex;justify-content:space-between;gap:16px;}
.mwi-assets-panel .asset-history-tooltip-row>span {color:var(--assets-muted);}
.mwi-assets-panel .asset-history-tooltip-row>strong {font-weight:600;text-align:right;overflow-wrap:anywhere;min-width:0;max-width:280px;white-space:pre-wrap;}
.mwi-assets-panel .asset-history-range-summary {display:flex;align-items:flex-start;gap:14px;flex-wrap:wrap;margin:10px 0 6px;padding:12px 16px;border-radius:9px;background:#13231d;border:1px solid #335747;font-variant-numeric:tabular-nums;}
.mwi-assets-panel .asset-history-range-summary>div {flex:1;min-width:0;}
.mwi-assets-panel .asset-history-range-time {font-size:14px;overflow-wrap:anywhere;color:#c5ecdc;font-weight:500;}
.mwi-assets-panel .asset-history-range-metrics {display:flex;flex-wrap:wrap;gap:12px 28px;margin-top:8px;}
.mwi-assets-panel .asset-history-range-metrics>div {display:flex;flex-direction:column;gap:2px;min-width:0;}
.mwi-assets-panel .asset-history-range-metrics span {font-size:13px;color:var(--assets-muted);}
.mwi-assets-panel .asset-history-range-metrics strong {font-size:17px;font-weight:650;overflow-wrap:anywhere;}
.mwi-assets-panel .asset-history-caption {min-height:26px;color:#c2d2cc;font-size:14px;line-height:1.55;font-variant-numeric:tabular-nums;margin:8px 0 0;overflow-wrap:anywhere;}
.mwi-assets-panel .asset-history-muted {font-size:13px;line-height:1.65;color:var(--assets-muted);}
.mwi-assets-panel .asset-history-legend {display:flex;flex-wrap:wrap;gap:6px;margin:6px 0;}
.mwi-assets-panel .asset-history-legend:empty {display:none;}
.mwi-assets-panel .asset-history-legend button::before {content:"";display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:6px;background:var(--series-color);}
.mwi-assets-panel .asset-history>details {border-top:1px solid var(--assets-line);margin-top:8px;font-size:14px;}

/* Right Stage: Live Delta Ledger */
.mwi-assets-panel .asset-ledger-card {display:flex;flex-direction:column;justify-content:space-between;gap:10px;}
.mwi-assets-panel .asset-ledger-baseline-note {font-size:13px;color:var(--assets-muted);padding:8px 11px;border-radius:7px;background:#12171a;border:1px solid #263036;font-variant-numeric:tabular-nums;margin-bottom:6px;}
.mwi-assets-panel .asset-history-table {font:inherit;border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums;min-width:340px;font-size:14px;}
.mwi-assets-panel .asset-history-table :is(td,th) {padding:9px 7px;text-align:right;border-bottom:1px solid #242d33;white-space:nowrap;}
.mwi-assets-panel .asset-history-table :is(td,th):first-child {text-align:left;}
.mwi-assets-panel .asset-history-table th {background:var(--assets-surface);color:var(--assets-muted);font-weight:500;font-size:13px;}
.mwi-assets-panel .asset-history-table .asset-history-total {font-weight:650;background:#141e1a;}
.mwi-assets-panel .asset-history-table td:first-child button {padding:4px 9px;min-height:30px;font-size:13px;background:#13191c;}
.mwi-assets-panel .asset-history-scroll {overflow:auto;max-width:100%;max-height:360px;}
.mwi-assets-panel .asset-history-diff {margin:8px 0 0;border-top:1px solid var(--assets-line);padding-top:4px;font-size:14px;}
.mwi-assets-panel .asset-history-comparison {border-top:1px solid var(--assets-line);margin-top:6px;font-size:14px;}
.mwi-assets-panel .asset-history-table .asset-note-cell {white-space:pre-wrap;min-width:150px;max-width:260px;overflow-wrap:anywhere;text-align:left;}

/* Item Icons, Tables & Holdings */
.mwi-assets-panel .mwi-assets-item-icon {width:24px;height:24px;flex-shrink:0;}
.mwi-assets-panel .mwi-assets-item-label {display:inline-flex;align-items:center;gap:7px;text-align:left;font-weight:500;}
.mwi-assets-panel :is(.asset-table,.asset-holding-table) {font:inherit;width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums;min-width:440px;font-size:14px;}
.mwi-assets-panel :is(.asset-table,.asset-holding-table) :is(th,td) {padding:11px 8px;text-align:left;border-bottom:1px solid #252e34;vertical-align:middle;}
.mwi-assets-panel :is(.asset-table,.asset-holding-table) th {color:var(--assets-muted);font-weight:500;background:var(--assets-surface);position:sticky;top:0;font-size:13px;}
.mwi-assets-panel :is(.asset-table,.asset-holding-table) th:not(:first-child), .mwi-assets-panel :is(.asset-table,.asset-holding-table) .asset-number {text-align:right;white-space:nowrap;}
.mwi-assets-panel :is(.asset-table,.asset-holding-table) td:first-child {min-width:160px;max-width:320px;overflow-wrap:anywhere;}
.mwi-assets-panel :is(.asset-table,.asset-holding-table) td small {display:block;color:var(--assets-muted);font-size:12.5px;margin-left:31px;margin-top:2px;}
.mwi-assets-panel :is(.asset-table,.asset-holding-table) tbody tr:hover {background:#1e2826;}
.mwi-assets-panel .asset-holding-table {min-width:460px;}
.mwi-assets-panel .asset-holding-table .mwi-assets-item-icon {width:28px;height:28px;}
.mwi-assets-panel .asset-holding-table .mwi-assets-item-label {gap:10px;}
.mwi-assets-panel .asset-holding-table td small {margin-left:38px;}
.mwi-assets-panel .asset-value {font-weight:650;}
.mwi-assets-panel .asset-scroll {overflow:auto;max-width:100%;max-height:560px;}

/* Details Workbench & Quick Filters */
.mwi-assets-panel .asset-categories {display:flex;flex-wrap:wrap;gap:7px;margin:12px 0;}
.mwi-assets-panel .asset-categories button {background:#12171a;font-size:14px;display:inline-flex;align-items:center;gap:6px;}
.mwi-assets-panel .asset-cat-count {font-size:12px;color:var(--assets-muted);background:#0c0f11;padding:1px 6px;border-radius:4px;}
.mwi-assets-panel .asset-quick-lenses {display:flex;flex-wrap:wrap;gap:7px;margin-bottom:12px;}
.mwi-assets-panel .asset-quick-lenses button {font-size:13px;min-height:33px;padding:5px 11px;}
.mwi-assets-panel .asset-controls {display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px;margin:10px 0 14px;}
.mwi-assets-panel .asset-controls-inputs {display:flex;align-items:center;flex-wrap:wrap;gap:12px;}
.mwi-assets-panel .asset-controls label {display:flex;gap:8px;align-items:center;color:var(--assets-muted);font-size:14px;}
.mwi-assets-panel .asset-filter-summary {font-size:14px;color:#bce0cf;background:#131c19;border:1px solid #2d4239;border-radius:8px;padding:6px 12px;font-variant-numeric:tabular-nums;}
.mwi-assets-panel .asset-pager {display:flex;gap:12px;align-items:center;margin:14px 0 0;flex-wrap:wrap;color:var(--assets-muted);font-size:14px;}
.mwi-assets-panel .asset-houses>details {border-bottom:1px solid var(--assets-line);padding:8px 0;}
.mwi-assets-panel .asset-houses summary {color:var(--assets-text);font-size:15px;font-weight:500;}

/* Sunk Progression Dedicated Tab */
.mwi-assets-panel .asset-progression-view {display:flex;flex-direction:column;gap:14px;}
.mwi-assets-panel .asset-progression-grid {display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:14px;align-items:start;}
.mwi-assets-panel .asset-progression-list {display:flex;flex-direction:column;gap:7px;margin-top:12px;font-size:14px;font-variant-numeric:tabular-nums;}
.mwi-assets-panel .asset-progression-row {display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 10px;border-radius:7px;background:#12171a;border:1px solid #242e33;}

/* Notes, Management & Unified Docs Tab */
.mwi-assets-panel .asset-notes-card {position:relative;}
.mwi-assets-panel .asset-notes-card .asset-section-header {padding-right:124px;margin-bottom:6px;}
.mwi-assets-panel .asset-date-notes>summary {position:absolute;top:16px;right:20px;max-width:140px;color:#a4e8c4;font-size:14px;font-weight:500;padding:4px 0;}
.mwi-assets-panel .asset-note-editor {display:grid;gap:10px;max-width:640px;margin-top:8px;}
.mwi-assets-panel .asset-note-editor label {display:flex;flex-direction:column;gap:6px;align-items:flex-start;font-size:14px;}
.mwi-assets-panel .asset-note-editor textarea {width:100%;resize:vertical;min-height:80px;}
.mwi-assets-panel .asset-note-list {max-height:240px;overflow:auto;}
.mwi-assets-panel .asset-note-row {display:flex;flex-direction:column;align-items:flex-start;gap:4px;padding:11px 0;border-top:1px solid #252f35;}
.mwi-assets-panel .asset-note-row button {flex-shrink:0;background:transparent;border:0;padding:0;min-height:26px;font-size:14px;font-weight:600;color:#9debc3;}
.mwi-assets-panel .asset-note-row span {min-width:0;white-space:pre-wrap;overflow-wrap:anywhere;font-size:14px;color:var(--assets-text);}
.mwi-assets-panel .asset-management {display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px;align-items:start;}
.mwi-assets-panel .asset-management-wide {grid-column:1/-1;}
.mwi-assets-panel .asset-backup>summary {font-size:16px;font-weight:600;color:var(--assets-text);padding:0 0 6px;}
.mwi-assets-panel .asset-quota-bar {height:8px;width:100%;border-radius:999px;background:#0d1113;border:1px solid #283338;overflow:hidden;margin-top:8px;}
.mwi-assets-panel .asset-quota-bar>span {display:block;height:100%;background:var(--assets-accent);border-radius:999px;}
.mwi-assets-panel .asset-notes-backup {margin:0;}
.mwi-assets-panel .asset-docs-view {display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px;align-items:start;}
.mwi-assets-panel .asset-docs-wide {grid-column:1/-1;}
.mwi-assets-panel .asset-docs-list {margin:10px 0 0;padding-left:18px;display:grid;gap:8px;color:var(--assets-muted);font-size:14px;line-height:1.65;}
.mwi-assets-panel .asset-docs-list strong {color:var(--assets-text);}

/* Responsive Container Breakpoints (1099 / 680) */
@container assets-workspace (max-width:1099px) {
 .mwi-assets-panel .asset-hero-split {grid-template-columns:minmax(0,1fr);}
 .mwi-assets-panel .asset-overview-grid {grid-template-columns:minmax(0,1fr);}
 .mwi-assets-panel .asset-progression-grid {grid-template-columns:minmax(0,1fr);}
 .mwi-assets-panel .asset-docs-view {grid-template-columns:minmax(0,1fr);}
 .mwi-assets-panel .asset-metric>strong {font-size:clamp(23px,3.6cqi,31px);}
 .mwi-assets-panel .asset-history-chart {height:360px;}
 .mwi-assets-panel .asset-history-stage-categories .asset-history-chart {height:390px;}
}
@container assets-workspace (max-width:680px) {
 .mwi-assets-panel {font-size:14px;}
 .mwi-assets-panel .asset-header {padding:10px 14px 6px;gap:8px;}
 .mwi-assets-panel .asset-navigation {padding:2px 14px 10px;gap:4px;}
 .mwi-assets-panel .asset-navigation button {flex:1 1 auto;padding:5px 8px;font-size:13px;text-align:center;}
 .mwi-assets-panel .asset-body {padding:14px;}
 .mwi-assets-panel .asset-wealth-top {grid-template-columns:minmax(0,1fr);}
 .mwi-assets-panel .asset-distribution-list {grid-template-columns:minmax(0,1fr);}
 .mwi-assets-panel .asset-lens-bar {display:grid;grid-template-columns:repeat(2,minmax(0,1fr));}
 .mwi-assets-panel .asset-history-stats {grid-template-columns:minmax(0,1fr);}
 .mwi-assets-panel .asset-metric>strong {font-size:clamp(20px,4.8cqi,26px);letter-spacing:-.025em;}
 .mwi-assets-panel :is(.asset-hero-wealth,.asset-hero-lens,.asset-history,.asset-ledger-card,.asset-holdings,.asset-notes-card,.asset-detail-view,.asset-progression-card,.asset-management-card,.asset-backup,.asset-docs-card) {padding:14px;}
 .mwi-assets-panel .asset-history-chart {height:280px;}
 .mwi-assets-panel .asset-history-stage-categories .asset-history-chart {height:310px;}
 .mwi-assets-panel .asset-management {grid-template-columns:minmax(0,1fr);}
 .mwi-assets-panel .asset-controls-inputs, .mwi-assets-panel .asset-controls label {width:100%;flex-wrap:wrap;}
 .mwi-assets-panel .asset-controls input {flex:1;min-width:0;}
 .mwi-assets-panel .asset-date-notes>summary {right:14px;top:14px;}
}
@media (prefers-reduced-motion:reduce) {.mwi-assets-panel button {transition:none;}}
`;
  app.styles = {
    categoryColors,
    installStyles() {
      if (root.document.getElementById("mwi-assets-styles")) return;
      const style = root.document.createElement("style");
      style.id = "mwi-assets-styles";
      style.textContent = css;
      root.document.head.append(style);
    }
  };
})(globalThis);


// ---- source/ui/analysis-ui.js ----
(function initAssetAnalysisUI(root) {
  "use strict";
  const app = root.MWILayuAssetsPlugin, { analysis, history, core } = root.MWILayuAssets;
  const presetsConfig = [
    ["farming", "纯搬砖产出", ["cash", "inventory", "other", "market"]],
    ["liquid", "可流通身家", ["cash", "inventory", "equipped", "other", "market"]],
    ["nohouse", "不含房屋", analysis.categoryIds.filter(id => id !== "houses")],
    ["all", "全选类别", [...analysis.categoryIds]]
  ];
  const sameSet = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
  const sameNotes = (a, b) => a.length === b.length && a.every((n, i) => n.date === b[i].date && n.text === b[i].text && n.revision === b[i].revision);
  const isClosedDbError = cause => cause?.name === "InvalidStateError" || /closing|closed/i.test(cause?.message || "");

  function create(onChange) {
    const d = root.document;
    const el = (tag, text, cls) => { const node = d.createElement(tag); if (text != null) node.textContent = text; if (cls) node.className = cls; return node; };
    const button = (text, action) => { const b = el("button", text); b.type = "button"; b.onclick = action; return b; };
    const field = (text, input) => { const label = el("label", text); input.setAttribute("aria-label", text); label.append(input); return label; };

    const lensBar = el("div", null, "asset-lens-bar");
    lensBar.setAttribute("role", "group");
    lensBar.setAttribute("aria-label", "收益观察透镜");
    const presetButtons = new Map();
    for (const [id, title, ids] of presetsConfig) {
      const b = button(title, () => choose(ids));
      b.dataset.lensPreset = id;
      presetButtons.set(id, { button: b, ids: analysis.categories(ids) });
      lensBar.append(b);
    }

    const filter = el("details", null, "asset-analysis-filter"), filterTitle = el("summary", "自定义统计类别 · 全部类别");
    const choices = el("fieldset", null, "asset-analysis-choices"); choices.append(el("legend", "勾选参与变化与走势统计的类别"));
    const filterStatus = el("p", null, "asset-history-muted"); filterStatus.setAttribute("role", "status");
    filter.append(filterTitle, choices);
    const selection = el("p", null, "asset-analysis-selection");

    const notesPanel = el("section", null, "asset-notes-card"), notesHeader = el("div", null, "asset-section-header");
    notesPanel.hidden = true; notesPanel.setAttribute("aria-label", "日期备注");
    notesHeader.append(el("h3", "日期备注"));
    const element = el("details", null, "asset-date-notes"), notesTitle = el("summary", "编辑备注");
    const editor = el("form", null, "asset-note-editor"), day = el("input"), content = el("textarea");
    day.type = "date"; day.required = true; content.maxLength = 500; content.rows = 3; content.placeholder = "记录强化、建房或换图挂机节点（最多 500 字）";
    const save = el("button", "保存备注"), remove = button("删除该日备注", () => write("")), reload = button("重新载入备注", () => { loadDraft(); status.textContent = "已载入此日期最近读取的备注。"; });
    save.type = "submit";
    const status = el("p", null, "asset-history-muted"); status.setAttribute("role", "status");
    const actions = el("div", null, "asset-history-toolbar"); actions.append(save, remove, reload);
    const counter = el("span", "0 / 500", "asset-history-muted");
    editor.append(field("备注日期（北京时间）", day), field("备注内容", content), counter, actions);
    const list = el("div", null, "asset-note-list");
    element.append(notesTitle, editor, status);
    notesPanel.append(notesHeader, element, list);

    const backup = el("section", null, "asset-management-card asset-notes-backup");
    const exportButton = button("导出当前角色备注", exportData), file = el("input"), apply = button("合并导入备注", importData);
    file.type = "file"; file.accept = ".json,application/json"; apply.hidden = true;
    const backupStatus = el("p"); backupStatus.setAttribute("role", "status");
    const backupControls = el("div", null, "asset-history-toolbar"); backupControls.append(exportButton, field("选择备注备份", file), apply);
    backup.append(el("h3", "日期备注备份"), backupControls, backupStatus);

    let opening = null;
    let owner = null, key = "", generation = 0, readId = 0, stopped = false, db = null, ready = false, busy = false, dirty = false, revision = null, editingDay = "", incoming = null;
    let selected = [...analysis.categoryIds], notes = [], spriteBase = "";
    const inputs = new Map();
    for (const id of analysis.categoryIds) {
      const input = el("input"); input.type = "checkbox"; input.checked = true; input.dataset.analysisCategory = id;
      const label = field(history.categories[id], input); inputs.set(id, { input, label }); choices.append(label);
      input.onchange = () => choose(analysis.categoryIds.filter(cid => inputs.get(cid).input.checked));
    }

    function controls() {
      const disabled = !owner || !ready || busy;
      for (const node of [...choices.querySelectorAll("input"), ...lensBar.querySelectorAll("button"), day, content, save, reload, exportButton, file, apply]) node.disabled = disabled;
      remove.disabled = disabled || !notes.some(n => n.date === day.value);
      if (!busy) for (const [id, { input }] of inputs) input.checked = selected.includes(id);
      for (const [, entry] of presetButtons) {
        entry.button.setAttribute("aria-pressed", String(sameSet(selected, entry.ids)));
      }
      const all = selected.length === analysis.categoryIds.length;
      filterTitle.textContent = `自定义统计类别 · ${all ? "全部类别" : `已选 ${selected.length} 类`}`;
      selection.hidden = all;
      selection.textContent = all ? "" : `当前统计：${selected.map(id => history.categories[id]).join("、")}`;
      notesTitle.textContent = `编辑备注${notes.length ? ` · ${notes.length} 条` : ""}`;
      counter.textContent = `${content.value.length} / 500${dirty ? " · 未保存" : ""}`;
    }

    function loadDraft() {
      const note = notes.find(n => n.date === day.value);
      editingDay = day.value; revision = note?.revision ?? null; content.value = note?.text ?? ""; dirty = false; controls();
    }
    function paintNotes() {
      list.replaceChildren();
      for (const note of [...notes].reverse()) {
        const row = el("div", null, "asset-note-row"), edit = button(note.date, () => {
          element.open = true;
          if (dirty) { status.textContent = "请先保存当前草稿，或点击重新载入备注放弃草稿，再切换日期。"; return; }
          day.value = note.date; loadDraft(); content.focus();
        });
        edit.setAttribute("aria-label", `编辑 ${note.date} 的备注`);
        row.append(edit, el("span", note.text)); list.append(row);
      }
      if (!notes.length) list.append(el("p", "尚无备注。"));
      controls();
    }
    function resetDb(target = db) {
      if (target && db === target) { try { db.close(); } catch (_) {} db = null; }
      opening = null;
    }
    async function ensureDb() {
      if (db) return db;
      if (!opening) {
        opening = analysis.open().then(value => {
          const prev = value.onversionchange;
          value.onversionchange = event => { prev?.(event); resetDb(value); };
          value.onclose = () => resetDb(value);
          return value;
        }).catch(error => { opening = null; throw error; });
      }
      db = await opening;
      return db;
    }
    async function read() {
      if (!owner || stopped) return;
      const scope = owner, current = generation, requestId = ++readId;
      let activeDb = null;
      try {
        activeDb = await ensureDb();
        if (stopped) { resetDb(activeDb); return; }
        let data;
        try { data = await analysis.read(activeDb, scope); }
        catch (err) {
          if (!isClosedDbError(err)) throw err;
          resetDb(activeDb);
          activeDb = await ensureDb();
          if (stopped) { resetDb(activeDb); return; }
          data = await analysis.read(activeDb, scope);
        }
        if (current !== generation || requestId !== readId || stopped) return;
        const changed = !ready || !sameSet(selected, data.categories) || !sameNotes(notes, data.notes);
        selected = data.categories; notes = data.notes; ready = true; retry.hidden = true;
        if (filterStatus.textContent.startsWith("分析设置读取失败")) filterStatus.textContent = "";
        if (!changed) { controls(); return; }
        if (!dirty) loadDraft();
        paintNotes(); onChange(selected, notes);
      } catch (error) {
        if (isClosedDbError(error)) resetDb(activeDb);
        if (current === generation && !stopped) { retry.hidden = false; filterStatus.textContent = `分析设置读取失败：${error.message}。可点击重试；资产记录仍可查看。`; controls(); }
      }
    }
    const retry = button("重试读取", () => { filterStatus.textContent = ""; retry.hidden = true; read(); });
    const filterFeedback = el("div"); filterFeedback.append(filterStatus, retry); retry.hidden = true;

    async function choose(values) {
      const current = generation, scope = owner;
      let activeDb = null;
      try {
        values = analysis.categories(values);
        if (!ready || busy || !scope) return;
        busy = true; controls();
        activeDb = await ensureDb();
        const result = await analysis.saveCategories(activeDb, scope, values);
        if (current !== generation || stopped) return;
        selected = result; filterStatus.textContent = ""; onChange(selected, notes); connection.announce();
      } catch (error) {
        if (isClosedDbError(error)) resetDb(activeDb);
        if (current === generation) filterStatus.textContent = `筛选未保存：${error.message}；原选择继续生效。`;
      }
      finally { if (current === generation) { busy = false; controls(); } }
    }
    async function write(value) {
      if (!ready || busy || !owner) return;
      const current = generation, scope = owner;
      let activeDb = null;
      try {
        const target = analysis.date(day.value), clean = analysis.text(value);
        if (target !== editingDay) throw new Error("日期已变更，请先重新载入备注");
        if (value !== "" && !clean) throw new Error("请填写备注；删除已有备注请使用删除按钮");
        busy = true; controls();
        activeDb = await ensureDb();
        const result = await analysis.saveNote(activeDb, scope, target, clean, revision);
        if (current !== generation || stopped) return;
        notes = notes.filter(n => n.date !== target); if (result) notes.push(result);
        notes.sort((a, b) => a.date.localeCompare(b.date));
        dirty = false; loadDraft(); paintNotes(); onChange(selected, notes);
        status.textContent = result ? "备注已保存。" : "备注已删除。"; connection.announce();
      } catch (error) {
        if (isClosedDbError(error)) resetDb(activeDb);
        if (current === generation) { dirty = true; status.textContent = `未保存：${error.message}`; await read(); }
      }
      finally { if (current === generation) { busy = false; controls(); } }
    }
    editor.onsubmit = event => { event.preventDefault(); if (!content.value.trim()) { status.textContent = "请填写备注；删除请使用删除按钮。"; return; } write(content.value); };
    content.oninput = () => { dirty = true; counter.textContent = `${content.value.length} / 500 · 未保存`; };
    day.onchange = () => {
      if (dirty) { day.value = editingDay; status.textContent = "请先保存当前草稿，或点击重新载入备注放弃草稿，再切换日期。"; return; }
      loadDraft(); status.textContent = "";
    };
    async function exportData() {
      if (!ready || busy || !owner) return;
      const current = generation, scope = owner;
      let activeDb = null;
      try {
        activeDb = await ensureDb();
        const data = await analysis.exportNotes(activeDb, scope);
        if (current !== generation || stopped) return;
        const url = root.URL.createObjectURL(new Blob([JSON.stringify(data)], { type: "application/json" })), link = el("a");
        link.href = url; link.download = `mwi-assets-notes-${scope.server}-${scope.characterId}-${history.dayKey(Date.now())}.json`; link.click(); root.setTimeout(() => root.URL.revokeObjectURL(url), 30000);
        backupStatus.textContent = `已导出 ${data.notes.length} 条备注。`;
      } catch (error) {
        if (isClosedDbError(error)) resetDb(activeDb);
        if (current === generation) backupStatus.textContent = `导出失败：${error.message}`;
      }
    }
    file.onchange = async () => {
      incoming = null; apply.hidden = true; const source = file.files[0], current = generation, scope = owner;
      if (!source || !scope) return;
      try {
        if (source.size > 16 * 1024 * 1024) throw new Error("请选择不超过 16 MB 的备注备份");
        const data = JSON.parse(await source.text());
        if (current !== generation || stopped) return;
        const rows = analysis.validateBackup(data, scope); incoming = data; apply.hidden = false;
        backupStatus.textContent = `${scope.server} · 角色 ${scope.characterId} · ${rows.length} 条备注。合并仅补充空缺日期，保留同日已有备注。`;
      } catch (error) { if (current === generation) backupStatus.textContent = `未导入：${error.message}`; }
    };
    async function importData() {
      if (!incoming || !ready || busy || !owner) return;
      const current = generation, scope = owner;
      let activeDb = null;
      try {
        busy = true; controls();
        activeDb = await ensureDb();
        const result = await analysis.importNotes(activeDb, scope, incoming);
        if (current !== generation || stopped) return;
        incoming = null; apply.hidden = true; file.value = "";
        backupStatus.textContent = `新增 ${result.added} 条，保留已有 ${result.skipped} 条。`; await read(); connection.announce();
      } catch (error) {
        if (isClosedDbError(error)) resetDb(activeDb);
        if (current === generation) backupStatus.textContent = `导入失败，未写入备注：${error.message}`;
      }
      finally { if (current === generation) { busy = false; controls(); } }
    }
    const connection = analysis.connect(read);
    const onFocus = () => { if (!owner || stopped || notesPanel.hidden || lensBar.closest?.("[hidden]")) return; read(); };
    root.addEventListener("focus", onFocus);
    controls();
    return { lensBar, filter, selection, feedback: filterFeedback, element, notesPanel, backup, update(value, base = "") {
      notesPanel.hidden = !value;
      const nextKey = value ? `${value.server}:${value.characterId}` : "";
      if (base !== spriteBase) { spriteBase = base; const { label, input } = inputs.get("cash"); label.replaceChildren(app.itemUI.identity({ itemHrid: core.coin }, base, "金币"), input); }
      if (nextKey === key) return;
      key = nextKey; owner = value ? core.scope(value) : null; generation++; readId++; ready = busy = dirty = false;
      selected = [...analysis.categoryIds]; notes = []; incoming = null; apply.hidden = true; file.value = "";
      day.value = history.dayKey(Date.now()); status.textContent = backupStatus.textContent = filterStatus.textContent = "";
      loadDraft(); paintNotes(); read();
    }, destroy() { stopped = true; generation++; owner = null; notes = []; incoming = null; connection.close(); root.removeEventListener("focus", onFocus); resetDb(db); } };
  }
  app.assetAnalysisUI = Object.freeze({ create });
})(globalThis);


// ---- source/ui/history-ui.js ----
(function initAssetHistoryUI(root) {
  "use strict";
  const app = root.MWILayuAssetsPlugin, { core, history, analysis } = root.MWILayuAssets;
  const colors = { total: "#6ed6a6", ...app.styles.categoryColors };
  const numFormat = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 });
  const tsFormat = new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
  const hmFormat = new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", hour12: false });
  const number = n => n == null ? "—" : numFormat.format(n);
  const signed = n => n == null ? "—" : `${n > 0 ? "+" : ""}${number(n)}`;
  const compact = n => { const a = Math.abs(n); return a >= 1e9 ? `${number(n / 1e9)}B` : a >= 1e6 ? `${number(n / 1e6)}M` : a >= 1e3 ? `${number(n / 1e3)}K` : number(n); };
  const timestamp = at => tsFormat.format(at);
  function findYesterday(daily, current) {
    if (!current || !daily?.length) return null;
    const targetDay = history.dayNumber(current.at) - 1;
    for (let i = daily.length - 1; i >= 0; i--) {
      const d = history.dayNumber(daily[i].at);
      if (d === targetDay) return daily[i];
      if (d < targetDay) break;
    }
    return null;
  }
  const hourlyRate = (amount, endAt, startAt) => {
    if (amount == null || !Number.isFinite(amount) || typeof endAt !== "number" || typeof startAt !== "number" || endAt <= startAt) return null;
    const rate = amount / ((endAt - startAt) / 3600000);
    return Number.isFinite(rate) ? rate : null;
  };
  function pointFromValuation(snapshot, config, valuation, basis = "known") {
    const v = valuation || core.evaluate(snapshot, config, "native");
    const values = { total: basis === "known" || v.complete ? v.knownTotal : null };
    for (const id of Object.keys(v.totals)) values[id] = basis === "known" || v.categoryComplete[id] ? v.totals[id] : null;
    return { id: snapshot.id, at: snapshot.observedAt, day: history.dayKey(snapshot.observedAt), values,
      basis, coverage: Object.keys(v.totals).join(","), knownTotal: v.knownTotal, unpriced: v.unpriced, stale: v.stale, valuation: v, snapshot, config };
  }

  function create() {
    const d = root.document;
    const buildHistory = history.createBuilder();
    let chosen = [...analysis.categoryIds], notes = [], notesByDate = new Map(), rawModel = null;
    const syncNotesMap = () => { notesByDate = new Map(); for (let i = 0; i < notes.length; i++) notesByDate.set(notes[i].date, notes[i]); };
    const categoryLabel = id => id === "total" && chosen.length !== analysis.categoryIds.length ? "所选类别已估值合计" : id === "total" ? "已估值资产合计" : history.categories[id];
    const analysisView = app.assetAnalysisUI.create((values, records) => {
      chosen = values; notes = records; syncNotesMap();
      if (!rawModel) return;
      model = analysis.select(rawModel, chosen);
      baseline = [model.first, ...model.points].find(p => p?.id === baselineId) || model.baseline;
      paintComparison(); paintChart();
    });
    const el = (tag, text, cls) => { const n = d.createElement(tag); if (text != null) n.textContent = text; if (cls) n.className = cls; return n; };
    const button = (text, action) => { const b = el("button", text); b.type = "button"; b.onclick = action; return b; };
    const field = (text, input) => { const label = el("label", text); input.setAttribute("aria-label", text); label.append(input); return label; };

    const element = el("section", null, "asset-history"); element.setAttribute("aria-label", "资产历史与变化");
    const historyError = el("p", null, "asset-warning"); historyError.setAttribute("role", "status");
    const title = el("h3", "资产走势"), note = el("p", null, "asset-history-muted"), stats = el("div", null, "asset-history-stats");

    const modes = el("div", null, "asset-chart-modes"), ranges = el("div", null, "asset-history-toolbar asset-chart-ranges"), legend = el("div", null, "asset-history-legend");
    modes.setAttribute("role", "group"); modes.setAttribute("aria-label", "历史图类型");
    ranges.setAttribute("aria-label", "历史日期范围");
    const from = el("input"), to = el("input"); from.type = to.type = "date";
    const dates = el("div", null, "asset-history-toolbar asset-history-dates"); dates.hidden = true;
    dates.append(field("起始日期", from), field("结束日期", to), button("重置缩放", () => { from.value = to.value = ""; paintChart(); }));
    const dateError = el("p", null, "asset-history-muted"); dateError.setAttribute("role", "status");
    const svg = d.createElementNS("http://www.w3.org/2000/svg", "svg"); svg.classList.add("asset-history-chart"); svg.setAttribute("viewBox", "0 0 960 300"); svg.setAttribute("role", "img"); svg.setAttribute("tabindex", "0");
    const tooltip = el("div", null, "asset-history-tooltip"), help = el("p", null, "asset-history-muted");
    tooltip.hidden = true;
    const caption = el("div", null, "asset-history-caption"); caption.setAttribute("aria-live", "polite");
    const chartStage = el("div", null, "asset-history-stage"); chartStage.append(svg, tooltip);
    const rangeSummary = el("div", null, "asset-history-range-summary"); rangeSummary.hidden = true;
    const rangeResult = el("div"); rangeResult.setAttribute("role", "status");
    const clearRange = button("清除区间对比", () => { clearSelection(); showPoint(selected, false); });
    rangeSummary.append(rangeResult, clearRange);

    const dataDetails = el("details", null, "asset-history-data"), dataRows = el("div", null, "asset-history-scroll"); dataDetails.append(el("summary", "查看图表数据"), dataRows);
    const dataPager = el("div", null, "asset-pager"), dataPageLabel = el("span");
    let dataPage = 0;
    const previousData = button("上一页记录", () => { dataPage--; paintData(); }), nextData = button("下一页记录", () => { dataPage++; paintData(); });
    dataPager.append(previousData, dataPageLabel, nextData); dataDetails.append(dataPager);
    const more = el("details", null, "asset-history-more"); more.append(el("summary", "更多图表数据"), dataDetails);

    const chartHeader = el("div", null, "asset-chart-header");
    const chartTop = el("div", null, "asset-chart-top");
    chartTop.append(title, modes);
    chartHeader.append(chartTop, ranges);
    element.append(historyError, chartHeader, dates, dateError, legend, chartStage, rangeSummary, caption, more);

    const ledger = el("section", null, "asset-ledger-card");
    ledger.setAttribute("aria-label", "变动账本");
    const ledgerHeader = el("div", null, "asset-section-header");
    ledgerHeader.append(el("h3", "变动账本"));
    const averageNote = el("div", null, "asset-ledger-baseline-note");
    const comparison = el("div", null, "asset-history-scroll"); comparison.tabIndex = 0; comparison.setAttribute("aria-label", "分项资产变化，可横向滚动");

    const baselineSelect = el("select"), compareControls = el("div", null, "asset-history-toolbar"); compareControls.append(field("对比记录", baselineSelect));
    const compareDetails = el("details", null, "asset-history-comparison"); compareDetails.append(el("summary", "切换对比基准时刻"), compareControls);

    const diff = el("details", null, "asset-history-diff"), diffCategory = el("select"), diffBody = el("div", null, "asset-history-scroll"), diffNote = el("p", null, "asset-history-muted");
    diff.append(el("summary", "查看分项中的物品变化"), field("变化分项", diffCategory), diffNote, diffBody);
    for (const [id, text] of Object.entries(history.categories).filter(([id]) => id !== "total")) { const option = el("option", text); option.value = id; diffCategory.append(option); }
    diffCategory.value = "inventory";

    const ledgerTop = el("div");
    ledgerTop.append(ledgerHeader, averageNote, comparison, compareDetails, diff);
    ledger.append(ledgerTop);

    const details = el("div", null, "asset-history-metadata"); details.append(note, help);
    const analysisControls = el("div", null, "asset-analysis-strip");
    analysisControls.append(analysisView.lensBar, analysisView.feedback, analysisView.selection, analysisView.filter);

    let state = {}, model = null, baseline = null, baselineId = "", mode = "total", days = "all", visible = [], selected = 0, hoveredIndex = -1;
    let lastScope = "", lastDayKey = "", seriesSignature = "", liveSignature = "", graphSeries = [];
    const enabled = new Set(Object.keys(colors).filter(id => id !== "total")), modeButtons = {}, rangeButtons = {};
    let cursor = null, locatePoint = () => {}, detailRevision = 0, stopped = false, optionsSignature = "", svgBounds = null;
    const detailCache = new Map(), detailPending = new Map();
    let rangeAnchor = null, rangeEnd = null, dragPointer = null, paintSelection = () => {}, moveRaf = 0, pendingMoveEvent = null;
    const cancelPendingMove = () => { if (moveRaf) { root.cancelAnimationFrame(moveRaf); moveRaf = 0; } pendingMoveEvent = null; };

    function clearSelection() {
      rangeAnchor = rangeEnd = null;
      if (dragPointer != null && svg.hasPointerCapture(dragPointer)) svg.releasePointerCapture(dragPointer);
      dragPointer = null; rangeSummary.hidden = true; paintSelection();
    }
    function showSelection() {
      hidePoint();
      const start = visible[Math.min(rangeAnchor, rangeEnd)], end = visible[Math.max(rangeAnchor, rangeEnd)];
      if (!start || !end) return;
      const elapsed = end.at - start.at, seconds = Math.floor(elapsed / 1000);
      const duration = `${Math.floor(seconds / 86400)}天 ${Math.floor(seconds % 86400 / 3600)}小时 ${Math.floor(seconds % 3600 / 60)}分 ${seconds % 60}秒`;
      rangeResult.replaceChildren(el("div", `${timestamp(start.at)} → ${timestamp(end.at)}（北京时间）`, "asset-history-range-time"));
      const metrics = el("div", null, "asset-history-range-metrics");
      const metric = (label, value, amount) => { const cell = el("div"); cell.append(el("span", label), el("strong", value, signClass(amount))); metrics.append(cell); };
      const delta = history.pointChange(end, start);
      metric("时间跨度", duration);
      metric("资产变化量", signed(delta.amount), delta.amount);
      metric("变化百分比", delta.percent == null ? "—" : `${signed(delta.percent)}%`, delta.percent);
      const hourly = hourlyRate(delta.amount, end.at, start.at);
      metric("平均每小时变化", hourly != null ? `${signed(hourly)} / 小时` : "—", hourly);
      rangeResult.append(metrics);
      const warnings = [elapsed <= 0 ? "请选择两个不同时刻的记录；零时长不计算每小时变化。" : "", start.coverage !== end.coverage ? "两端统计口径不同，无法计算资产变化；可选择两端共有类别后重新对比。" : "", delta.percent == null && start.values.total === 0 ? "起点资产为零，不计算变化百分比。" : "", start.unpriced || end.unpriced ? `两端未估值 ${start.unpriced} / ${end.unpriced} 项，仅比较已估值资产。` : ""];
      if (warnings.some(Boolean)) rangeResult.append(el("p", warnings.filter(Boolean).join(" "), "asset-history-muted"));
      rangeSummary.hidden = false; paintSelection();
    }

    for (const [id, text] of [["total", "已估值资产"], ["daily", "每日已估值变化"], ["categories", "分项资产"]]) {
      const b = button(text, () => { mode = id; paintChart(); }); modeButtons[id] = b; modes.append(b);
    }
    for (const value of [1, 3, 7, 15, 30, 90, 180, 365, "all"]) {
      const b = button(value === "all" ? "全部" : `${value}天`, () => { days = value; from.value = to.value = ""; dates.hidden = true; paintChart(); });
      rangeButtons[value] = b; ranges.append(b);
    }
    const custom = button("自定义", () => { dates.hidden = !dates.hidden; custom.setAttribute("aria-expanded", String(!dates.hidden)); if (!dates.hidden) from.focus(); });
    custom.setAttribute("aria-expanded", "false"); ranges.append(custom);
    const signClass = n => n > 0 ? "asset-up" : n < 0 ? "asset-down" : "";

    function table(headers) {
      const t = el("table", null, "asset-history-table"), h = el("thead"), r = el("tr"), body = el("tbody");
      for (const text of headers) { const th = el("th", text); th.scope = "col"; r.append(th); } h.append(r); t.append(h, body); return { t, body };
    }
    function paintComparison() {
      const rows = history.comparison(model.current, baseline).filter(row => row.id === "total" || chosen.includes(row.id)), total = rows[0];
      const yesterday = findYesterday(model.daily, model.current);
      const todayChange = yesterday ? history.pointChange(model.current, yesterday) : { amount: model.today, percent: null };
      const baselineHourly = baseline ? hourlyRate(total.amount, model.current?.at, baseline.at) : null;
      const todayHourly = yesterday ? hourlyRate(todayChange.amount, model.current?.at, yesterday.at) : null;

      stats.replaceChildren();
      const cardDefs = [
        ["较对比记录", total.amount, total.percent, baselineHourly, baseline ? `对比 ${timestamp(baseline.at)}` : "尚无较早记录", baseline ? `对比 ${timestamp(baseline.at)}；资产变化不等同于交易利润` : "尚无较早记录可供比较"],
        ["当日变化", todayChange.amount, todayChange.percent, todayHourly, "较上一日末条记录", "与上一日最后一条记录比较；缺少连续记录时不计算"]
      ];
      const selectedScope = chosen.length === analysis.categoryIds.length ? "全部类别" : `所选类别 · ${chosen.map(id => history.categories[id]).join("、")}`;
      for (const [label, value, pct, rate, sub, tip] of cardDefs) {
        const cell = el("div", null, "asset-metric");
        const top = el("div");
        top.append(el("span", label, "asset-metric-label"), el("strong", signed(value), signClass(value)));
        const badges = el("div", null, "asset-stat-badges");
        if (pct != null) badges.append(el("small", `${signed(pct)}%`, signClass(pct)));
        if (rate != null) badges.append(el("span", `${signed(rate)} / 小时`, `asset-hourly-pill ${signClass(rate)}`.trim()));
        if (badges.children.length) top.append(badges);
        cell.title = tip;
        cell.append(top, el("p", `${selectedScope} · ${sub}`, "asset-metric-scope"));
        stats.append(cell);
      }

      const { t, body } = table(["项目", "当前已估值", "已估值变化", "比例"]);
      for (const row of rows) {
        const tr = el("tr", null, row.id === "total" ? "asset-history-total" : ""), name = el("td");
        const identity = row.id === "cash" ? app.itemUI.identity({ itemHrid: "/items/coin" }, state.spriteBase, categoryLabel(row.id)) : el("span", categoryLabel(row.id));
        if (row.id !== "total") {
          const b = button(null, () => { diffCategory.value = row.id; diff.open = true; paintDiff(); diff.scrollIntoView({ block: "nearest" }); });
          b.append(identity); name.append(b);
        } else name.append(identity);
        tr.dataset.historyCategory = row.id;
        tr.append(name, el("td", number(row.current)), el("td", signed(row.amount), signClass(row.amount)), el("td", row.percent == null ? "—" : `${signed(row.percent)}%`, signClass(row.percent)));
        body.append(tr);
      }
      averageNote.textContent = `${baseline ? `对比：${timestamp(baseline.at)}` : "尚无较早对比记录"} · 近 7 天日均 ${signed(model.average)}（${model.averageDays} 天）`;
      comparison.replaceChildren(t);
      for (const option of diffCategory.options) option.disabled = !chosen.includes(option.value);
      if (!chosen.includes(diffCategory.value)) diffCategory.value = chosen[0];
      paintDiff();
    }

    async function paintDiff() {
      const revision = ++detailRevision;
      if (!model || !diff.open) return;
      let before = baseline;
      if (before && !before.valuation.lines) {
        const id = before.id, scope = lastScope;
        diffNote.textContent = "正在读取所选记录的物品明细…"; diffBody.replaceChildren(); diff.setAttribute("aria-busy", "true");
        try {
          if (!detailCache.has(id)) {
            if (!detailPending.has(id)) detailPending.set(id, state.loadEntry(id));
            const pending = detailPending.get(id);
            let entry;
            try { entry = await pending; } finally { if (detailPending.get(id) === pending) detailPending.delete(id); }
            if (stopped || scope !== lastScope) return;
            detailCache.set(id, history.summarize(entry.snapshot, entry.config, "native", "known"));
            if (detailCache.size > 4) detailCache.delete(detailCache.keys().next().value);
          }
          if (stopped || revision !== detailRevision || scope !== lastScope || baseline?.id !== id) return;
          before = detailCache.get(id);
        } catch (error) {
          if (!stopped && revision === detailRevision) { diffNote.textContent = `物品明细读取失败：${error.message}。请重新展开重试。`; diffBody.replaceChildren(); }
          return;
        } finally { if (!stopped && revision === detailRevision) diff.removeAttribute("aria-busy"); }
      }
      const rows = history.itemChanges(model.current, before, diffCategory.value);
      diffNote.textContent = rows == null ? "缺少完整的对比记录，暂不能计算该分项变化。" : `数量与价值按各自记录对比（缺价显示 —）。${rows.length > 200 ? `共 ${rows.length} 项，显示变化最大的 200 项。` : ""}`;
      const { t, body } = table(["物品", "原数量 → 当前", "原价值", "当前价值", "变化"]);
      for (const row of (rows || []).slice(0, 200)) {
        const tr = el("tr"), name = el("td"); name.append(app.itemUI.identity(row, state.spriteBase, `${state.names?.[row.itemHrid] || row.name}${row.enhancementLevel ? ` +${row.enhancementLevel}` : ""}`));
        if (row.houseRoomHrid) name.append(el("small", ` · ${row.houseRoomHrid.split("/").pop()}`));
        tr.append(name, el("td", `${number(row.previousCount)} → ${number(row.currentCount)}`), el("td", number(row.previous)), el("td", number(row.current)), el("td", signed(row.amount), signClass(row.amount))); body.append(tr);
      }
      diffBody.replaceChildren(rows?.length ? t : el("p", rows ? "该分项没有变化。" : "—"));
    }

    function paintOptions() {
      if (!model || !compareDetails.open) return;
      const options = [...new Map([model.first, ...model.points].filter(p => p && p.at < model.current.at).map(p => [p.id, p])).values()];
      const next = `${options.length}:${options[0]?.id || ""}:${options.at(-1)?.id || ""}`;
      if (next !== optionsSignature) {
        optionsSignature = next; baselineSelect.replaceChildren();
        if (!options.length) { const o = el("option", "尚无较早的同口径记录"); o.value = ""; baselineSelect.append(o); }
        const fragment = d.createDocumentFragment();
        for (const p of options) { const o = el("option", timestamp(p.at)); o.value = p.id; fragment.append(o); }
        baselineSelect.append(fragment);
      }
      baselineSelect.value = baseline?.id || ""; baselineSelect.disabled = !options.length;
    }

    function paintData() {
      if (!dataDetails.open) { dataRows.replaceChildren(); dataPager.hidden = true; return; }
      dataPage = Math.max(0, Math.min(dataPage, Math.max(0, Math.ceil(visible.length / 100) - 1)));
      const { t, body } = table(["记录时间（北京时间）", ...graphSeries.map(id => mode === "daily" ? "每日已估值变化" : categoryLabel(id)), "未估值项数", "日期备注"]);
      const frag = d.createDocumentFragment();
      for (const p of visible.slice(dataPage * 100, (dataPage + 1) * 100)) { const tr = el("tr"); tr.append(el("td", timestamp(p.at)), ...graphSeries.map(id => el("td", number(pointValue(p, id)))), el("td", number(p.unpriced)), el("td", notesByDate.get(p.day)?.text || "", "asset-note-cell")); frag.append(tr); }
      body.append(frag);
      dataRows.replaceChildren(t); dataPager.hidden = visible.length <= 100;
      dataPageLabel.textContent = `${dataPage + 1} / ${Math.max(1, Math.ceil(visible.length / 100))} 页 · ${visible.length} 条`;
      previousData.disabled = dataPage === 0; nextData.disabled = (dataPage + 1) * 100 >= visible.length;
    }

    function pointValue(point, id) { return mode === "daily" ? point.delta : point.values[id]; }
    function hidePoint() { hoveredIndex = -1; tooltip.hidden = true; if (cursor) cursor.setAttribute("visibility", "hidden"); }
    function showPoint(index, active = true) {
      selected = Math.max(0, Math.min(visible.length - 1, index));
      const point = visible[selected];
      caption.textContent = point ? `${timestamp(point.at)} · ${graphSeries.map(id => `${mode === "daily" ? "每日已估值变化" : categoryLabel(id)} ${number(pointValue(point, id))}`).join(" · ")} · 未估值 ${point.unpriced} 项` : "所选日期范围没有记录。";
      if (!point || !active) { hidePoint(); return; }
      hoveredIndex = selected;
      tooltip.replaceChildren();
      tooltip.append(el("div", `${timestamp(point.at)}（北京时间）`, "asset-history-tooltip-time"));
      const row = (label, value, cls = "") => { const cell = el("div", null, "asset-history-tooltip-row"); cell.append(el("span", label), el("strong", value, cls)); tooltip.append(cell); };
      for (const id of graphSeries) row(mode === "daily" ? "每日已估值变化" : categoryLabel(id), number(pointValue(point, id)));
      const previous = visible[selected - 1], first = visible[0];
      for (const [label, reference] of [["合计较上条", previous], ["合计较区间首条", first]]) {
        const delta = history.pointChange(point, reference);
        row(label, `${signed(delta.amount)}${delta.percent == null ? "" : ` (${signed(delta.percent)}%)`}`, signClass(delta.amount));
      }
      row("未估值", `${point.unpriced} 项`);
      const annotation = notesByDate.get(point.day);
      if (annotation) row("日期备注", annotation.text.length > 60 ? `${annotation.text.slice(0, 60)}…（全文见日期备注）` : annotation.text);
      tooltip.hidden = false; locatePoint(point);
    }

    function paintChart() {
      if (!model) return;
      cancelPendingMove();
      clearSelection();
      svgBounds = null; hoveredIndex = -1;
      for (const [id, b] of Object.entries(modeButtons)) b.setAttribute("aria-pressed", String(id === mode));
      const hasDates = Boolean(from.value || to.value), invalidDates = Boolean(from.value && to.value && from.value > to.value);
      for (const [id, b] of Object.entries(rangeButtons)) b.setAttribute("aria-pressed", String(!hasDates && id === String(days)));
      custom.setAttribute("aria-pressed", String(hasDates)); custom.setAttribute("aria-expanded", String(!dates.hidden));
      from.setAttribute("aria-invalid", String(invalidDates)); to.setAttribute("aria-invalid", String(invalidDates));
      dateError.textContent = invalidDates ? "起始日期不能晚于结束日期，请调整日期范围。" : "";
      chartStage.classList.toggle("asset-history-stage-categories", mode === "categories");
      legend.replaceChildren();
      if (mode === "categories") for (const [id, text] of Object.entries(history.categories).filter(([id]) => chosen.includes(id))) {
        const b = button(text, () => { enabled.has(id) ? enabled.delete(id) : enabled.add(id); paintChart(); });
        if (id === "cash") b.replaceChildren(app.itemUI.identity({ itemHrid: "/items/coin" }, state.spriteBase, text));
        b.style.setProperty("--series-color", colors[id]); b.setAttribute("aria-pressed", String(enabled.has(id))); legend.append(b);
      }
      const filtered = chosen.length !== analysis.categoryIds.length;
      title.textContent = filtered ? "所选类别走势" : "资产走势";
      graphSeries = mode === "categories" ? [...enabled].filter(id => chosen.includes(id)) : ["total"];
      visible = invalidDates ? [] : history.range(mode === "daily" ? model.daily : model.points, hasDates ? "all" : days, model.current?.at).filter(p => (!from.value || p.day >= from.value) && (!to.value || p.day <= to.value));
      const ns = "http://www.w3.org/2000/svg", frag = d.createDocumentFragment();
      const shape = (tag, attrs, text, parent = frag) => { const n = d.createElementNS(ns, tag); for (const [key, value] of Object.entries(attrs)) n.setAttribute(key, value); if (text != null) n.textContent = text; if (parent) parent.append(n); return n; };
      const width = Math.max(350, svg.clientWidth), height = Math.max(220, svg.clientHeight);
      const left = 76, right = width - 14, center = (left + right) / 2, bottom = height - 56;
      svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
      svg.setAttribute("aria-label", `${filtered ? "所选类别 · " : ""}${modeButtons[mode].textContent}，${visible.length} 条${mode === "daily" ? "每日" : "采样"}记录；使用左右方向键查看`);
      let hasValue = false, lo = mode === "daily" ? 0 : Infinity, hi = mode === "daily" ? 0 : -Infinity;
      for (let i = 0; i < visible.length; i++) {
        const p = visible[i];
        for (let j = 0; j < graphSeries.length; j++) {
          const v = pointValue(p, graphSeries[j]);
          if (v == null) continue;
          hasValue = true;
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
      }
      if (!hasValue) { lo = 0; hi = 1; }
      const pad = Math.max((hi - lo) * 0.08, Math.abs(hi) * 0.01, 1), min = lo - pad, max = hi + pad;
      const firstAt = visible[0]?.at || 0, lastAt = visible.at(-1)?.at || 0;
      const x = p => lastAt === firstAt ? center : left + (p.at - firstAt) / (lastAt - firstAt) * (right - left);
      const y = v => bottom - (v - min) / (max - min) * (bottom - 26);
      for (let i = 0; i <= 5; i++) {
        const v = min + (max - min) * i / 5, yy = y(v);
        shape("line", { x1: left, x2: right, y1: yy, y2: yy, stroke: "var(--assets-line)", "stroke-dasharray": "3 5", "pointer-events": "none" });
        shape("text", { x: left - 10, y: yy + 4.5, "text-anchor": "end", fill: "var(--assets-muted)", "font-size": 13.5, "pointer-events": "none" }, compact(v));
      }
      const maxTicks = width >= 1100 ? 8 : width >= 680 ? 6 : 4;
      const tickCount = visible.length ? Math.min(maxTicks, Math.floor((right - left) / 88) + 1) : 0;
      for (let i = 0; i < tickCount; i++) {
        const ratio = tickCount === 1 ? 0.5 : i / (tickCount - 1), at = firstAt + ratio * (lastAt - firstAt), xx = firstAt === lastAt ? center : left + ratio * (right - left);
        const attrs = { x: xx, "text-anchor": i === 0 ? "start" : i === tickCount - 1 ? "end" : "middle", fill: "var(--assets-muted)", "font-size": 12.5, "data-time-tick": "true", "pointer-events": "none" };
        if (firstAt === lastAt && i > 0) break;
        const longRange = lastAt - firstAt >= 60 * history.dayMs;
        shape("text", { ...attrs, y: height - 26 }, history.dayKey(at).slice(longRange ? 2 : 5));
        if (mode !== "daily" && !longRange) shape("text", { ...attrs, y: height - 8 }, hmFormat.format(at));
      }
      const decimatePath = visible.length > 1200;
      const minDotStep = visible.length * graphSeries.length > 500 ? Math.max(4, Math.ceil(graphSeries.length * 1.5)) : 0;
      let firstSampleCircle = null;
      const dotRadius = (right - left) / visible.length < 8 ? 1.5 : 2.8, lastVisible = visible.at(-1);
      for (const id of graphSeries) {
        let lastDot = -Infinity;
        const pathParts = [], areaParts = [];
        let previous = null, firstX = 0, lastX = 0, bucketCol = null, bFirstY = 0, bLastY = 0, bMinY = 0, bMaxY = 0, bMinFirst = true;
        const flushBucket = () => {
          if (bucketCol == null) return;
          const cmd = `${bucketCol},${bFirstY.toFixed(1)}`;
          pathParts.push(`L${cmd}`); areaParts.push(`L${cmd}`);
          if (bMaxY - bMinY >= 0.8) {
            const y1 = (bMinFirst ? bMinY : bMaxY).toFixed(1), y2 = (bMinFirst ? bMaxY : bMinY).toFixed(1);
            pathParts.push(`L${bucketCol},${y1} L${bucketCol},${y2}`);
            areaParts.push(`L${bucketCol},${y1} L${bucketCol},${y2}`);
          }
          if (Math.abs(bLastY - bFirstY) >= 0.4) {
            pathParts.push(`L${bucketCol},${bLastY.toFixed(1)}`);
            areaParts.push(`L${bucketCol},${bLastY.toFixed(1)}`);
          }
          bucketCol = null;
        };
        const closeArea = () => { flushBucket(); if (previous) areaParts.push(`L${lastX},${bottom} L${firstX},${bottom} Z`); };
        for (let i = 0; i < visible.length; i++) {
          const p = visible[i], value = pointValue(p, id);
          if (value == null) { closeArea(); previous = null; continue; }
          const connected = previous && (id !== "total" || p.coverage === previous.coverage) && history.dayNumber(p.at) - history.dayNumber(previous.at) <= 1;
          const xx = x(p), yy = y(value);
          if (!connected) {
            closeArea(); firstX = xx; lastX = xx;
            pathParts.push(`M${xx},${yy}`); areaParts.push(`M${xx},${yy}`);
          } else if (decimatePath) {
            const col = Math.round(xx);
            if (col === bucketCol) {
              bLastY = yy;
              if (yy < bMinY) { bMinY = yy; bMinFirst = false; }
              if (yy > bMaxY) { bMaxY = yy; bMinFirst = true; }
            } else {
              flushBucket();
              bucketCol = col; bFirstY = bLastY = bMinY = bMaxY = yy; bMinFirst = true;
            }
            lastX = xx;
          } else {
            lastX = xx; pathParts.push(`L${xx},${yy}`); areaParts.push(`L${xx},${yy}`);
          }
          if (!minDotStep || xx - lastDot >= minDotStep || p === lastVisible) {
            const dot = shape("circle", { cx: xx, cy: yy, r: dotRadius, fill: colors[id], "data-sample": "true" });
            if (!firstSampleCircle) firstSampleCircle = dot;
            lastDot = xx;
          }
          previous = p;
        }
        closeArea();
        const path = pathParts.join(" "), area = areaParts.join(" ");
        if (id === "total" && mode === "total" && area) {
          const fill = shape("path", { d: area, fill: colors[id], "fill-opacity": 0.11, "pointer-events": "none" }, null, null);
          frag.insertBefore(fill, firstSampleCircle);
        }
        if (path) shape("path", { d: path, fill: "none", stroke: colors[id], "stroke-width": 2.2, "vector-effect": "non-scaling-stroke", "pointer-events": "none" });
      }
      if (!hasValue) shape("text", { x: center, y: height / 2, "text-anchor": "middle", fill: "var(--assets-muted)", "font-size": 14 }, visible.length ? mode === "daily" ? "尚无连续两天记录，跨日后可查看每日变化" : "暂无已估值数据可绘制" : "此范围内暂无历史记录");
      else if (visible.length === 1) shape("text", { x: center, y: 19, "text-anchor": "middle", fill: "var(--assets-muted)", "font-size": 13 }, "已保存首个采样点，后续采样后显示走势");
      if (notes.length && visible.length) {
        const visibleFirstByDay = new Map();
        for (let i = 0; i < visible.length; i++) if (!visibleFirstByDay.has(visible[i].day)) visibleFirstByDay.set(visible[i].day, visible[i]);
        for (let i = 0; i < notes.length; i++) {
          const annotation = notes[i], p = visibleFirstByDay.get(annotation.date);
          if (!p) continue;
          const marker = shape("path", { d: `M${x(p)},14 l4.5,4.5 l-4.5,4.5 l-4.5,-4.5 Z`, fill: "var(--assets-accent)", "data-note-date": annotation.date });
          const description = d.createElementNS(ns, "title"); description.textContent = `${annotation.date}：${annotation.text}`; marker.append(description);
        }
      }
      paintData();
      cursor = shape("g", { class: "asset-history-cursor", visibility: "hidden", "pointer-events": "none", "aria-hidden": "true" });
      const guide = shape("line", { y1: 26, y2: bottom, stroke: "var(--assets-accent)", "stroke-width": 1, "stroke-dasharray": "4 3" }, null, cursor);
      const markers = graphSeries.map(id => shape("circle", { r: 5.5, fill: colors[id], stroke: "var(--assets-bg)", "stroke-width": 2 }, null, cursor));
      locatePoint = point => {
        const xx = x(point); cursor.setAttribute("visibility", "visible"); guide.setAttribute("x1", xx); guide.setAttribute("x2", xx);
        markers.forEach((dot, index) => { const value = pointValue(point, graphSeries[index]); dot.setAttribute("visibility", value == null ? "hidden" : "visible"); dot.setAttribute("cx", xx); dot.setAttribute("cy", value == null ? 26 : y(value)); });
        const panelWidth = tooltip.offsetWidth, preferred = xx > width / 2 ? xx - panelWidth - 14 : xx + 14;
        tooltip.style.left = `${Math.max(4, Math.min(width - panelWidth - 4, preferred))}px`;
      };
      const selectionLayer = shape("g", { "pointer-events": "none", "aria-hidden": "true", "data-range-selection": "true", visibility: "hidden" });
      svg.replaceChildren(frag);
      paintSelection = () => {
        selectionLayer.replaceChildren();
        selectionLayer.setAttribute("visibility", rangeAnchor == null ? "hidden" : "visible");
        if (rangeAnchor == null || !visible[rangeAnchor] || !visible[rangeEnd]) return;
        const a = x(visible[rangeAnchor]), b = x(visible[rangeEnd]);
        const selFrag = d.createDocumentFragment();
        shape("rect", { x: Math.min(a, b), y: 26, width: Math.abs(b - a), height: bottom - 26, fill: "var(--assets-accent)", "fill-opacity": .12 }, null, selFrag);
        for (const index of [rangeAnchor, rangeEnd]) {
          const p = visible[index], xx = x(p);
          shape("line", { x1: xx, x2: xx, y1: 26, y2: bottom, stroke: "var(--assets-accent)", "stroke-width": 1.5 }, null, selFrag);
          for (const id of graphSeries) { const v = pointValue(p, id); if (v != null) shape("circle", { cx: xx, cy: y(v), r: 6, fill: colors[id], stroke: "var(--assets-bg)", "stroke-width": 2 }, null, selFrag); }
        }
        selectionLayer.append(selFrag);
      };
      showPoint(visible.length - 1, false);
      const getBounds = () => svgBounds || (svgBounds = svg.getBoundingClientRect());
      const nearestPoint = event => {
        if (!visible.length) return;
        const bounds = getBounds(), ratio = (event.clientX - bounds.left) / bounds.width;
        const targetAt = firstAt + (ratio * width - left) / (right - left) * (lastAt - firstAt);
        let lo = 0, hi = visible.length;
        while (lo < hi) { const mid = (lo + hi) >>> 1; if (visible[mid].at < targetAt) lo = mid + 1; else hi = mid; }
        let nearest = Math.min(lo, visible.length - 1);
        if (nearest > 0 && Math.abs(visible[nearest - 1].at - targetAt) <= Math.abs(visible[nearest].at - targetAt)) nearest--;
        const nearestX = x(visible[nearest]);
        for (let i = nearest + 1; i < visible.length && x(visible[i]) - nearestX <= 0.5; i++) nearest = i;
        return nearest;
      };
      const applyMove = event => {
        if (!visible.length) return;
        const index = nearestPoint(event);
        if (dragPointer === event.pointerId) {
          if (index === rangeEnd) return;
          rangeEnd = index; selected = index; showSelection();
        } else if (rangeAnchor == null) {
          if (index === hoveredIndex && !tooltip.hidden) return;
          showPoint(index);
        }
      };
      svg.onpointerenter = () => { svgBounds = svg.getBoundingClientRect(); };
      svg.onpointerdown = event => {
        if (!event.isPrimary || event.button !== 0 || visible.length < 2 || mode === "daily") return;
        cancelPendingMove();
        svgBounds = svg.getBoundingClientRect();
        const index = nearestPoint(event);
        const pointerX = svgBounds.width > 0 ? (event.clientX - svgBounds.left) / svgBounds.width * width : 0;
        if (rangeAnchor != null && (Math.abs(pointerX - x(visible[rangeAnchor])) <= 14 || Math.abs(pointerX - x(visible[rangeEnd])) <= 14)) {
          if (Math.abs(index - rangeAnchor) < Math.abs(index - rangeEnd)) rangeAnchor = rangeEnd;
        } else rangeAnchor = index;
        rangeEnd = index; dragPointer = event.pointerId;
        svg.focus({ preventScroll: true }); svg.setPointerCapture(dragPointer); showSelection();
      };
      svg.onpointermove = event => {
        if (!visible.length) return;
        if (!moveRaf) {
          applyMove(event);
          moveRaf = root.requestAnimationFrame(() => {
            moveRaf = 0;
            if (pendingMoveEvent) {
              const ev = pendingMoveEvent; pendingMoveEvent = null;
              applyMove(ev);
            }
          });
        } else {
          pendingMoveEvent = { clientX: event.clientX, pointerId: event.pointerId };
        }
      };
      svg.onpointerup = event => {
        if (dragPointer !== event.pointerId) return;
        cancelPendingMove();
        rangeEnd = nearestPoint(event); selected = rangeEnd;
        dragPointer = null; if (svg.hasPointerCapture(event.pointerId)) svg.releasePointerCapture(event.pointerId);
        showSelection();
      };
      svg.onpointercancel = () => { cancelPendingMove(); clearSelection(); };
      svg.onlostpointercapture = () => { dragPointer = null; };
    }

    svg.onpointerleave = () => { cancelPendingMove(); svgBounds = null; if (d.activeElement !== svg) hidePoint(); };
    svg.onfocus = () => { if (rangeAnchor == null) showPoint(selected); }; svg.onblur = hidePoint;
    svg.onkeydown = event => {
      if (event.key === "Escape") { clearSelection(); hidePoint(); }
      else if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
        event.preventDefault();
        const next = Math.max(0, Math.min(visible.length - 1, event.key === "Home" ? 0 : event.key === "End" ? visible.length - 1 : selected + (event.key === "ArrowRight" ? 1 : -1)));
        if (event.shiftKey && visible.length > 1 && mode !== "daily") { if (rangeAnchor == null) rangeAnchor = selected; rangeEnd = selected = next; showSelection(); }
        else { clearSelection(); showPoint(next); }
      }
    };
    from.onchange = to.onchange = () => { dataPage = 0; paintChart(); }; diffCategory.onchange = paintDiff;
    diff.ontoggle = () => { if (!diff.open) { detailRevision++; diff.removeAttribute("aria-busy"); diffBody.replaceChildren(); } else paintDiff(); };
    dataDetails.ontoggle = paintData;
    compareDetails.ontoggle = () => { if (compareDetails.open) { paintOptions(); paintDiff(); } };
    baselineSelect.onchange = () => { baselineId = baselineSelect.value; baseline = [model.first, ...model.points].find(p => p?.id === baselineId) || null; paintComparison(); };

    let resizeSize = "";
    const observer = new root.ResizeObserver(entries => {
      const { width, height } = entries[0].contentRect, size = `${width}:${height}`;
      svgBounds = null;
      if (width > 0 && size !== resizeSize) { resizeSize = size; paintChart(); }
    });
    observer.observe(svg);

    return {
      element,
      ledger,
      details,
      notesBackup: analysisView.backup,
      stats,
      analysisControls,
      notes: analysisView.notesPanel,
      destroy() {
        stopped = true; cancelPendingMove();
        detailRevision++; detailCache.clear(); detailPending.clear();
        state = {}; model = rawModel = baseline = null; visible = []; notes = []; notesByDate.clear();
        observer.disconnect(); analysisView.destroy();
      },
      update(value) {
        state = value;
        help.textContent = `按实际保存的采样时间绘图，当前每 ${state.samplingMinutes ?? 30} 分钟采样（默认 30 分钟）；手动采集保存的记录也会显示。时间为北京时间，缺失日期不连线，不补造离线采样。新增技能和神龛前后的总额口径不同，交界处断线且不计算增减；选择两边都有的类别可继续比较。每日变化单独按每天最后一条保存记录计算。悬停或使用左右方向键查看记录，按住横向拖动或 Shift＋方向键对比任意挂机区间时速，Esc 清除选区。`;
        historyError.textContent = state.error || (state.data?.complete === false ? `正在分批建立历史索引，已载入 ${state.data.summaries?.length || 0} 条采样；已有记录和历史价格保持不变。` : "");
        element.setAttribute("aria-busy", String(state.data?.complete === false));
        if (!state.current?.config || ![2, 3, 4].includes(state.current.snapshot.schema)) {
          element.hidden = ledger.hidden = true; clearSelection(); stats.replaceChildren(); stats.hidden = analysisControls.hidden = true;
          note.textContent = ""; model = rawModel = null; seriesSignature = liveSignature = ""; lastScope = lastDayKey = "";
          detailRevision++; detailCache.clear(); detailPending.clear(); chosen = [...analysis.categoryIds]; notes = []; notesByDate.clear(); analysisView.update(null); return;
        }
        element.hidden = ledger.hidden = false; stats.hidden = analysisControls.hidden = false;
        const { snapshot, config } = state.current;
        const scope = `${snapshot.server}:${snapshot.characterId}`;
        if (scope !== lastScope) {
          detailRevision++; detailCache.clear(); detailPending.clear(); optionsSignature = ""; dataPage = 0;
          chosen = [...analysis.categoryIds]; notes = []; notesByDate.clear(); rawModel = null; seriesSignature = liveSignature = ""; baselineId = ""; days = "all";
          from.value = to.value = ""; dates.hidden = true; lastScope = scope; lastDayKey = ""; diff.open = false; compareDetails.open = false;
        }
        analysisView.update(snapshot, state.spriteBase);

        const summaries = state.data?.summaries, entries = state.data?.entries;
        const dayKey = history.dayKey(snapshot.observedAt);
        const maxSavedAt = summaries?.at(-1)?.observedAt ?? entries?.at(-1)?.snapshot?.observedAt ?? 0;
        const nextSeriesSig = [
          scope, dayKey, state.historyRevision ?? "",
          summaries?.length ?? "", summaries?.[0]?.id ?? "", summaries?.at(-1)?.id ?? "",
          entries?.length ?? "", entries?.[0]?.snapshot?.id ?? "", entries?.at(-1)?.snapshot?.id ?? "",
          state.data?.first?.snapshot?.id ?? "", state.data?.count ?? "", state.data?.legacyCount ?? "", state.data?.complete ?? "", state.error ?? ""
        ].join("|");
        const namesKey = state.namesRevision ?? Object.keys(state.names || {}).length;
        const nextLiveSig = `${snapshot.fingerprint}|${snapshot.rulesId}|${namesKey}`;

        if (nextSeriesSig === seriesSignature && nextLiveSig === liveSignature) return;

        // Fast O(1) live-tick path: saved history series did not change, so skip rebuilding thousands of points and keep the SVG chart untouched!
        if (rawModel && nextSeriesSig === seriesSignature && dayKey === lastDayKey && snapshot.observedAt >= maxSavedAt) {
          liveSignature = nextLiveSig;
          const rawCurrent = pointFromValuation(snapshot, config, state.valuation, "known");
          const yesterday = findYesterday(rawModel.daily, rawCurrent);
          rawModel = { ...rawModel, current: rawCurrent, today: history.pointChange(rawCurrent, yesterday).amount };
          if (chosen.length === analysis.categoryIds.length) {
            model = rawModel;
          } else {
            const single = analysis.select({ ...rawModel, points: [], first: null, baseline: rawModel.baseline, daily: yesterday ? [yesterday] : [] }, chosen);
            model = { ...model, current: single.current, today: single.today };
          }
          baseline = [model.first, ...model.points].find(p => p?.id === baselineId) || model.baseline;
          note.textContent = ["图表和分项仅汇总各次记录中已有官方价格的资产，缺价物品保留为未估值。变化包含数量、市价和可估值范围的变化，不等同于交易利润。", state.data?.legacyCount ? `另保留 ${state.data.legacyCount} 条旧报价记录，可从备份导出；不混入本图。` : "", state.error || "", `当前 ${model.current.unpriced} 项未估值；可在图表数据中核对各次采样的未估值项数。`].filter(Boolean).join(" ");
          paintComparison();
          return;
        }

        seriesSignature = nextSeriesSig;
        liveSignature = nextLiveSig;
        lastDayKey = dayKey;
        const currentEntry = { ...state.current, valuation: state.valuation };
        rawModel = summaries ? history.buildSummaries(summaries, currentEntry, "known")
          : buildHistory(entries || [], currentEntry, "native", state.data?.first, "known");
        model = analysis.select(rawModel, chosen);
        baseline = [model.first, ...model.points].find(p => p?.id === baselineId) || model.baseline;
        paintOptions();
        note.textContent = ["图表和分项仅汇总各次记录中已有官方价格的资产，缺价物品保留为未估值。变化包含数量、市价和可估值范围的变化，不等同于交易利润。", state.data?.legacyCount ? `另保留 ${state.data.legacyCount} 条旧报价记录，可从备份导出；不混入本图。` : "", state.error || "", `当前 ${model.current.unpriced} 项未估值；可在图表数据中核对各次采样的未估值项数。`].filter(Boolean).join(" ");
        paintComparison();
        paintChart();
      }
    };
  }
  app.assetHistoryUI = Object.freeze({ create });
})(globalThis);


// ---- source/ui/assets-ui.js ----
(function initAssetUI(root) {
  "use strict";
  const app = root.MWILayuAssetsPlugin, core = root.MWILayuAssets.core;
  const labels = { cash: "金币", inventory: "库存", equipped: "穿戴装备", other: "其他位置", market: "市场资产", houses: "房屋", abilities: "技能", shrines: "神龛" };
  const sunkIds = new Set(["houses", "abilities", "shrines"]);
  const roomNames = { dairy_barn: "牛棚", garden: "花园", log_shed: "伐木屋", forge: "锻造厂", workshop: "工坊", sewing_parlor: "缝纫室", kitchen: "厨房", brewery: "酿造厂", laboratory: "实验室", observatory: "天文台", dining_room: "餐厅", library: "图书馆", dojo: "道场", armory: "军械库", gym: "健身房", archery_range: "射箭场", mystical_study: "神秘研究室" };
  const moneyFormat = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 });
  const timeFormat = new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
  const zhCollator = new Intl.Collator("zh");
  const money = n => n == null ? "未估值" : moneyFormat.format(n);
  const time = n => typeof n === "number" && n > 0 ? timeFormat.format(n) : "尚未保存";

  function create({ onRefresh, onExport, onImport, onSamplingChange }) {
    const document = root.document;
    const el = (tag, text, cls) => { const node = document.createElement(tag); if (text != null) node.textContent = text; if (cls) node.className = cls; return node; };
    const element = el("section", null, "mwi-assets-panel"); element.id = "mwi-assets-panel";
    element.hidden = true; element.setAttribute("role", "tabpanel"); element.setAttribute("aria-label", "资产助手");

    // Top Header + Unified Navigation
    const header = el("header", null, "asset-header"), refresh = el("button", "立即采集", "asset-refresh-btn");
    refresh.type = "button"; refresh.setAttribute("aria-label", "重新采集并更新行情"); refresh.title = "立即采集当前角色资产并更新行情";
    const identity = el("div", null, "asset-identity"), briefStatus = el("span", "等待角色数据", "asset-status");
    const identityCopy = el("div", null, "asset-identity-copy"); identityCopy.append(el("h2", "资产助手"), briefStatus);
    const symbol = document.createElementNS("http://www.w3.org/2000/svg", "svg"); symbol.setAttribute("viewBox", "0 0 24 24"); symbol.setAttribute("aria-hidden", "true"); symbol.classList.add("asset-app-symbol");
    const symbolPath = document.createElementNS("http://www.w3.org/2000/svg", "path"); symbolPath.setAttribute("d", "M4 17v-5m5 5V7m5 10v-7m5 7V4"); symbol.append(symbolPath);
    identity.append(symbol, identityCopy);
    const headerActions = el("div", null, "asset-header-actions"); headerActions.append(refresh);
    header.append(identity, headerActions);

    const navigation = el("nav", null, "asset-navigation"); navigation.setAttribute("aria-label", "资产视图");
    const body = el("div", null, "asset-body"), status = el("p", null, "asset-record-status"), warning = el("p", null, "asset-warning"); warning.setAttribute("role", "status");

    // 1. Overview Tab — Full-Width Chart AT THE VERY TOP (#1 Position)
    const overview = el("section", null, "asset-overview"); overview.setAttribute("aria-label", "资产概览");
    const heroSplit = el("div", null, "asset-hero-split asset-metrics");
    const heroWealth = el("section", null, "asset-hero-wealth"); heroWealth.setAttribute("aria-label", "身家与构成");
    const wealthTop = el("div", null, "asset-wealth-top");
    const summary = el("div", null, "asset-summary asset-metric");
    const walletCard = el("div", null, "asset-wallet-card"), cashSummary = el("div", null, "asset-metric asset-cash-summary"), marketMini = el("div", null, "asset-market-mini");
    walletCard.append(cashSummary, marketMini);
    wealthTop.append(summary, walletCard);

    const dnaSection = el("div", null, "asset-dna-section");
    const dnaSummary = el("div", null, "asset-dna-summary"), dnaTrack = el("div", null, "asset-dna-track");
    dnaTrack.setAttribute("aria-hidden", "true");
    const allocation = el("div", null, "asset-allocation"), allocationMeta = el("div", null, "asset-allocation-meta");
    const allocationRing = el("div", null, "asset-allocation-ring"), allocationHole = el("div", null, "asset-allocation-hole"), allocationLabel = el("div", null, "asset-allocation-label"), largest = el("div", null, "asset-allocation-largest");
    allocationRing.setAttribute("aria-hidden", "true"); allocationRing.append(allocationHole);
    allocationMeta.append(allocationRing, allocationLabel);
    allocation.append(allocationMeta, largest);
    const distributionList = el("div", null, "asset-distribution-list");
    dnaSection.append(dnaSummary, dnaTrack, allocation, distributionList);
    heroWealth.append(wealthTop, dnaSection);

    const historyView = app.assetHistoryUI.create();
    const heroLens = el("section", null, "asset-hero-lens"); heroLens.setAttribute("aria-label", "收益观察透镜与时速");
    const lensHeader = el("div", null, "asset-lens-header");
    lensHeader.append(el("h3", "收益观察透镜与变化时速"));
    heroLens.append(lensHeader, historyView.analysisControls, historyView.stats);
    heroSplit.append(heroWealth, heroLens);

    const holdings = el("section", null, "asset-holdings"), holdingsHeader = el("div", null, "asset-section-header"), holdingsBody = el("div"), allHoldings = el("button", "查看全部");
    allHoldings.type = "button"; allHoldings.setAttribute("aria-label", "查看全部资产");
    holdingsHeader.append(el("h3", "主要资产 Top 5"), allHoldings);
    holdings.append(holdingsHeader, holdingsBody);

    const mainGrid = el("div", null, "asset-overview-grid asset-overview-equal");
    mainGrid.append(historyView.ledger, holdings);
    overview.append(historyView.element, heroSplit, mainGrid, historyView.notes);

    // 2. Details Tab
    const detailView = el("section", null, "asset-detail-view"); detailView.setAttribute("aria-label", "资产明细");
    const detailHeader = el("div", null, "asset-section-header"), filterSummary = el("div", null, "asset-filter-summary");
    detailHeader.append(el("h3", "仓库盘点与资产明细"), filterSummary);
    const categories = el("nav", null, "asset-categories"); categories.setAttribute("aria-label", "资产分类");
    const quickLenses = el("div", null, "asset-quick-lenses"); quickLenses.setAttribute("role", "group"); quickLenses.setAttribute("aria-label", "盘点快捷筛选");
    const controls = el("div", null, "asset-controls"), controlsInputs = el("div", null, "asset-controls-inputs"), query = el("input"), sort = el("select");
    query.type = "search"; query.placeholder = "搜索物品名称或 HRID";
    function field(title, input) { const label = el("label", title); label.append(input); return label; }
    for (const [value, title] of [["value", "价值从高到低"], ["name", "物品名称"], ["missing", "未估值优先"]]) { const option = el("option", title); option.value = value; sort.append(option); }
    const sortField = field("排序", sort);
    controlsInputs.append(field("搜索", query), sortField);
    controls.append(controlsInputs);
    const results = el("div"), pager = el("div", null, "asset-pager"), prev = el("button", "上一页"), next = el("button", "下一页"), pageLabel = el("span");
    prev.type = next.type = "button"; pager.append(prev, pageLabel, next);
    detailView.append(detailHeader, categories, quickLenses, controls, results, pager);

    // 3. Progression Tab
    const progressionView = el("section", null, "asset-progression-view"); progressionView.setAttribute("aria-label", "基建沉淀");
    const progressionSummaryCard = el("section", null, "asset-progression-card"), progressionGrid = el("div", null, "asset-progression-grid");
    progressionView.append(progressionSummaryCard, progressionGrid);

    // 4. Management Tab
    const management = el("section", null, "asset-management"); management.setAttribute("aria-label", "数据管理");
    const samplingControls = el("form", null, "asset-controls"), samplingInput = el("input"), saveSampling = el("button", "保存周期"), samplingStatus = el("span");
    samplingInput.type = "number"; samplingInput.min = "1"; samplingInput.max = "1440"; samplingInput.step = "1"; samplingInput.required = true;
    samplingInput.value = String(root.MWILayuAssets.sampling.defaultMinutes); samplingInput.style.width = "6em";
    samplingStatus.setAttribute("role", "status"); saveSampling.type = "submit";
    samplingControls.append(field("历史采样周期（分钟）", samplingInput), saveSampling, samplingStatus);
    const usage = el("p"), quotaBar = el("div", null, "asset-quota-bar"), quotaFill = el("span");
    quotaBar.hidden = true; quotaBar.setAttribute("aria-hidden", "true"); quotaBar.append(quotaFill);
    let renderedMinutes = null;

    const backup = el("details", null, "asset-backup asset-management-wide"); backup.open = true;
    backup.append(el("summary", "角色资产备份与合并"));
    const exportButton = el("button", "导出当前角色资产备份"), file = el("input"), importStatus = el("p"), apply = el("button", "合并导入记录");
    exportButton.type = apply.type = "button"; apply.hidden = true; file.type = "file"; file.accept = ".json,application/json";
    const backupControls = el("div", null, "asset-controls"); backupControls.append(exportButton, field("选择资产备份", file), apply);
    backup.append(backupControls, importStatus);


    const samplingCard = el("section", null, "asset-management-card");
    samplingCard.append(el("h3", "历史采样与存储配额"), samplingControls, usage, quotaBar);
    management.append(samplingCard, historyView.notesBackup, backup);

    // 5. Unified Documentation & Rules Tab ("说明")
    const docsView = el("section", null, "asset-docs-view"); docsView.setAttribute("aria-label", "口径与操作说明");
    function docCard(heading, items, wide = false) {
      const card = el("section", null, `asset-docs-card${wide ? " asset-docs-wide" : ""}`);
      card.append(el("h3", heading));
      const ul = el("ul", null, "asset-docs-list");
      for (const [lead, rest] of items) {
        const li = el("li"); li.append(el("strong", `${lead}：`), document.createTextNode(rest)); ul.append(li);
      }
      card.append(ul);
      return card;
    }
    const diagCard = el("section", null, "asset-docs-card asset-docs-wide");
    diagCard.append(el("h3", "当前采集状态与历史诊断"), status, historyView.details);
    const rulesDoc = docCard("资产估值与特殊折算口径", [
      ["市场物品与金币", "按当次采集的游戏官方原生市场价格估值（金币按 1 计价），不保证全部库存能按此价立即成交"],
      ["实习护符固定价", "各类、各强化等级实习护符统一按 250,000 金币/个固定估值，不改写旧规则快照"],
      ["房屋累计重建", "按当前材料价格计算 0 → 当前等级的全部累计材料成本；已消耗材料不再重复计入库存"],
      ["技能与公会神龛", "技能按当前等级门槛经验折算技能书（含学习的 1 本，保留一位小数，不计本级进度）；神龛为全公会共享累计升级投入（非个人可售资产），信用点取原生价格下最便宜的材料兑换成本"],
      ["缺价与主要资产", "缺少报价的物品保留为「未估值」，绝不按 0 填补；主要资产 Top 5 仅排非金币、非房屋材料的已知价值单项"]
    ]);
    const interactDoc = docCard("观察透镜、走势测速与变动账本", [
      ["流通与基建基因条", "实心色段代表可支配流通资产（金币、库存、穿戴装备、市场资产、其他位置），斜纹色段代表基建沉淀（房屋、技能、神龛）；点击任意类别直达明细"],
      ["收益观察透镜", "纯搬砖产出（排除穿戴装备涨跌与房/技/龛）、可流通身家、不含房屋及自定义勾选仅作用于变化指标、每小时速率、走势图与变动账本，完整总资产与金币余额保持不变"],
      ["区间拖拽测速", "在走势图按住鼠标横向拖动（或聚焦后按 Shift＋左右方向键/Home/End）可对比任意两保存时刻的净增减与平均每小时变化速率，按 Esc 清除选区"],
      ["变动账本与非利润声明", "变动账本点击任意分类可按需加载物品级数量与估值增减；所有资产变化均包含数量变化与市价波动，不等同于交易利润"]
    ]);
    const storageDoc = docCard("采样周期、本地同步与备份规则", [
      ["自动采样与手动采集", "默认每 30 分钟保存一次历史快照（可在数据管理设为 1–1440 分钟），当前视图每 5 秒刷新；点击「立即采集」会立刻保存并重新计时，关闭游戏期间不补造离线记录"],
      ["本地隔离与多页协同", "数据仅保存在当前浏览器 IndexedDB，按服务器与角色严格隔离；同一域名多开页签自动选举单一采集者写入并同步通知"],
      ["资产与备注双备份", "资产备份包含完整快照链、配置与历史每次原生报价，合并导入自动校验去重；日期备注单独备份（每日最多 500 字，无采样日也可备注），合并仅补充空缺日期并保留已有同日备注"]
    ], true);
    docsView.append(diagCard, rulesDoc, interactDoc, storageDoc);

    let state = {}, category = "all", quickLens = "all", page = 0, importData = null, stopped = false;
    let summarySignature = "", overviewSignature = "", holdingsSignature = "", progressionSignature = "", tableSignature = "";
    let cachedSprite = "", cachedValKey = "", cachedValuation = null;
    let filterButtons = {}, quickButtons = {}, distributionButtons = {}, roomOpen = new Set();

    const sections = { overview, details: detailView, progression: progressionView, management, docs: docsView }, viewButtons = {};
    function showView(id) {
      for (const [key, section] of Object.entries(sections)) { section.hidden = key !== id; viewButtons[key].setAttribute("aria-pressed", String(key === id)); }
      body.scrollTop = 0;
      if ((id === "overview" || id === "details" || id === "progression") && state.snapshot && state.config) render();
    }
    for (const [id, title] of [["overview", "概览"], ["details", "资产明细"], ["progression", "基建沉淀"], ["management", "数据管理"], ["docs", "说明"]]) {
      const btn = el("button", title); btn.type = "button"; btn.dataset.assetView = id;
      btn.onclick = () => showView(id); viewButtons[id] = btn; navigation.append(btn);
    }
    showView("overview");

    body.append(warning, overview, detailView, progressionView, management, docsView);
    element.append(header, navigation, body);
    document.body.append(element);

    allHoldings.onclick = () => { category = "all"; quickLens = "all"; page = 0; query.value = ""; showView("details"); query.focus(); };

    for (const [id, label] of [["all", "全部状态"], ["sellable", "库存可交易清仓"], ["unclaimed", "市场待领取"], ["unpriced", "仅看未估值"]]) {
      const btn = el("button", label); btn.type = "button"; btn.dataset.quickLens = id;
      btn.onclick = () => { quickLens = id; if (id === "sellable") category = "inventory"; if (id === "unclaimed") category = "market"; page = 0; render(); };
      quickButtons[id] = btn; quickLenses.append(btn);
    }

    const roomLabel = house => roomNames[house.houseRoomHrid.split("/").pop()] || house.name;
    function sprite() {
      if (cachedSprite) return cachedSprite;
      for (const use of document.querySelectorAll('use[href*="items_sprite"],use[xlink\\:href*="items_sprite"]')) {
        const url = new URL(use.getAttribute("href") || use.getAttribute("xlink:href"), root.location.href);
        if (url.origin === root.location.origin && /^\/(?:static\/media\/items_sprite\.|assets\/items_sprite[.-])[A-Za-z0-9_-]+\.svg$/.test(url.pathname)) {
          cachedSprite = url.pathname;
          return cachedSprite;
        }
      }
      return "";
    }

    function table(lines, spriteBase, className = "asset-table") {
      const region = el("div", null, "asset-scroll"); region.tabIndex = 0; region.setAttribute("role", "region");
      region.setAttribute("aria-label", className === "asset-table" ? "资产明细，可横向滚动" : "主要资产，可横向滚动");
      const tbl = el("table", null, className), head = el("thead"), row = el("tr"), tbody = el("tbody");
      for (const name of ["物品", "数量", "参考单价", "价值"]) { const th = el("th", name); th.scope = "col"; row.append(th); }
      head.append(row); tbl.append(head, tbody); region.append(tbl);
      const frag = document.createDocumentFragment();
      for (const line of lines) {
        const tr = el("tr"), nameCell = el("td");
        const name = state.names?.[line.itemHrid] || line.name;
        nameCell.append(app.itemUI.identity(line, spriteBase, name + (line.enhancementLevel ? ` +${line.enhancementLevel}` : "")));
        const location = line.houseRoomHrid
          ? roomNames[line.houseRoomHrid.split("/").pop()] || line.houseRoomHrid
          : line.category === "market"
            ? `${line.location}${line.listingId ? ` · #${line.listingId}` : ""}`
            : (line.category === "abilities" || line.category === "shrines")
              ? line.location
              : line.category === "inventory" ? "库存" : line.category === "cash" ? "随身" : labels[line.category] || line.location;
        nameCell.append(el("small", location));
        nameCell.title = `${line.location}${line.listingId ? ` · 订单 ${line.listingId}` : ""}`;
        const priceCell = el("td", money(line.price), "asset-number"), valueCell = el("td", money(line.subtotal), "asset-number asset-value");
        priceCell.title = line.reason || (line.itemHrid === core.coin ? "实际金额" : `${line.category === "shrines" ? "原生价格折算的公会成本" : "游戏原生价格"} · ${time(state.snapshot.nativeMarket?.observedAt)}`);
        tr.append(nameCell, el("td", line.count == null ? "未知" : money(line.count), "asset-number"), priceCell, valueCell);
        frag.append(tr);
      }
      tbody.append(frag);
      return region;
    }

    function renderProgression(valuation, base, namesKey) {
      const sig = `${state.snapshot.fingerprint}|${state.snapshot.rulesId}|${namesKey}|${base}`;
      if (sig === progressionSignature) return;
      progressionSignature = sig;
      const hasAbilities = state.snapshot.schema >= 4;
      const sunkKnown = core.amount((valuation.totals.houses || 0) + (valuation.totals.abilities || 0) + (valuation.totals.shrines || 0));
      progressionSummaryCard.replaceChildren(el("h3", `基建沉淀合计 · ${money(sunkKnown)}`));
      progressionGrid.replaceChildren();

      const houseCard = el("section", null, "asset-progression-card");
      const houseHead = el("div", null, "asset-section-header");
      const jumpHouse = el("button", "逐级材料 →"); jumpHouse.type = "button";
      jumpHouse.onclick = () => { category = "houses"; quickLens = "all"; page = 0; showView("details"); };
      houseHead.append(el("h3", `房屋重建 · ${money(valuation.totals.houses)}`), jumpHouse);
      const houseList = el("div", null, "asset-progression-list");
      for (const h of [...valuation.houses].sort((a, b) => b.known - a.known)) {
        const r = el("div", null, "asset-progression-row");
        r.append(el("span", `${roomLabel(h)} · ${h.level ?? "未知"} 级`), el("strong", `${money(h.known)}${h.complete ? "" : " + 未估值"}`));
        houseList.append(r);
      }
      if (!houseList.children.length) houseList.append(el("p", "暂无已建造房屋。"));
      houseCard.append(houseHead, houseList);

      const abilityCard = el("section", null, "asset-progression-card");
      abilityCard.append(el("h3", `技能折算 · ${valuation.totals.abilities == null ? "未采集" : money(valuation.totals.abilities)}`));
      const abilityList = el("div", null, "asset-progression-list");
      const abilityLines = valuation.lines.filter(l => l.category === "abilities").sort((a, b) => (b.subtotal ?? -1) - (a.subtotal ?? -1));
      for (const line of abilityLines.slice(0, 12)) {
        const r = el("div", null, "asset-progression-row");
        r.append(app.itemUI.identity(line, base, `${state.names?.[line.itemHrid] || line.name}（${money(line.count)} 本）`), el("strong", money(line.subtotal)));
        abilityList.append(r);
      }
      if (!abilityLines.length) abilityList.append(el("p", hasAbilities ? "暂无已学技能。" : "未采集。"));
      abilityCard.append(abilityList);

      const shrineCard = el("section", null, "asset-progression-card");
      shrineCard.append(el("h3", `公会神龛 · ${valuation.totals.shrines == null ? "未采集" : money(valuation.totals.shrines)}`));
      const shrineList = el("div", null, "asset-progression-list");
      const shrineLines = valuation.lines.filter(l => l.category === "shrines").sort((a, b) => (b.subtotal ?? -1) - (a.subtotal ?? -1));
      for (const line of shrineLines.slice(0, 12)) {
        const r = el("div", null, "asset-progression-row");
        r.append(app.itemUI.identity(line, base, `${state.names?.[line.itemHrid] || line.name} ×${money(line.count)}`), el("strong", money(line.subtotal)));
        shrineList.append(r);
      }
      if (!shrineLines.length) shrineList.append(el("p", hasAbilities ? "暂无神龛投入。" : "未采集。"));
      shrineCard.append(shrineList);

      progressionGrid.append(houseCard, abilityCard, shrineCard);
    }

    function render() {
      if (stopped) return;
      const { snapshot, config, savedAt, error, live } = state;
      const minutes = state.samplingMinutes ?? root.MWILayuAssets.sampling.defaultMinutes;
      if (renderedMinutes !== minutes) { samplingInput.value = String(minutes); renderedMinutes = minutes; }
      samplingStatus.textContent = `每 ${minutes} 分钟保存${savedAt ? ` · 下次约 ${time(savedAt + minutes * 60000)}` : " · 首次采集后开始计时"}`;
      if (state.storageUsage && state.storageUsage.quota > 0) {
        const ratio = Math.min(100, Math.max(0, state.storageUsage.usage / state.storageUsage.quota * 100));
        usage.textContent = `站点已用 ${money(state.storageUsage.usage / 1024 / 1024)} MB / 配额 ${money(state.storageUsage.quota / 1024 / 1024)} MB${ratio >= 80 ? "（接近配额，建议导出备份）" : ""}`;
        quotaBar.hidden = false; quotaFill.style.width = `${Math.max(ratio, 1)}%`;
      } else {
        usage.textContent = "";
        quotaBar.hidden = true;
      }

      status.textContent = snapshot ? `${snapshot.server} · 角色 ${snapshot.characterId} · 采集 ${time(snapshot.observedAt)} · 保存 ${time(savedAt)}${live ? "" : " · 上次记录"}` : "等待角色数据";
      briefStatus.textContent = snapshot ? `角色 ${snapshot.characterId} · ${live ? savedAt ? "已保存" : "等待保存" : "上次记录"}` : "等待角色数据";
      briefStatus.title = status.textContent;
      warning.textContent = error || "";

      if (!snapshot || !config) {
        historyView.update({});
        summary.replaceChildren(el("p", "进入游戏后，资产会自动出现在这里。", "asset-empty"));
        cashSummary.replaceChildren(el("span", "金币余额", "asset-metric-label"), el("strong", "—"));
        marketMini.replaceChildren(el("span", "市场挂单 —"));
        dnaSummary.replaceChildren(); dnaTrack.replaceChildren();
        holdingsBody.replaceChildren(el("p", "等待资产数据", "asset-empty"));
        summarySignature = overviewSignature = holdingsSignature = progressionSignature = tableSignature = cachedValKey = ""; cachedValuation = null;
        allocationRing.style.background = "var(--assets-line)"; allocationLabel.replaceChildren(el("strong", "—"), el("span", "等待数据"));
        largest.replaceChildren(); distributionList.replaceChildren(); distributionButtons = {};
        categories.replaceChildren(); filterButtons = {}; filterSummary.textContent = "";
        results.replaceChildren(el("p", "进入游戏后会自动采集全部资产。", "asset-empty"));
        progressionSummaryCard.replaceChildren(el("p", "等待资产数据", "asset-empty")); progressionGrid.replaceChildren();
        controls.hidden = quickLenses.hidden = pager.hidden = true; return;
      }

      controls.hidden = false;
      sortField.hidden = category === "houses";
      quickLenses.hidden = category === "houses";

      // Evaluate snapshot at most ONCE per cryptographic snapshot ID + rules ID!
      const valKey = `${snapshot.id}|${snapshot.rulesId}`;
      if (valKey !== cachedValKey || !cachedValuation) {
        cachedValuation = core.evaluate(snapshot, config, "native");
        cachedValKey = valKey;
      }
      const valuation = cachedValuation, base = sprite();
      const namesKey = state.namesRevision ?? Object.keys(state.names || {}).length;
      const priceAt = state.nativeCheckedAt ?? snapshot.nativeMarket?.observedAt;
      const stale = priceAt && Date.now() - priceAt >= 300000;

      historyView.update({
        current: { snapshot, config },
        valuation,
        data: state.historyData,
        historyRevision: state.historyRevision,
        error: state.historyError,
        samplingMinutes: minutes,
        names: state.names,
        namesRevision: namesKey,
        spriteBase: base,
        loadEntry: state.loadHistoryEntry
      });

      warning.textContent = [error, ...valuation.issues, valuation.unpriced ? `${valuation.unpriced} 项未估值；合计只包含已知价值。` : "", stale ? "原生价格已超过五分钟未成功刷新，请留意采集时间。" : ""].filter(Boolean).join("\n");

      const nextOverviewSig = `${snapshot.fingerprint}|${snapshot.rulesId}|${snapshot.schema}|${namesKey}|${base}`;
      if (nextOverviewSig !== summarySignature) {
        summarySignature = nextOverviewSig;
        const total = el("strong", null, "asset-total");
        const groups = money(valuation.knownTotal).split(",");
        groups.forEach((group, index) => {
          if (index) {
            const separator = el("span", ",", "asset-total-separator");
            const unit = { 1: "k", 2: "m", 3: "b" }[groups.length - index];
            if (unit) separator.dataset.unit = unit;
            total.append(separator);
          }
          total.append(document.createTextNode(group));
        });
        if (groups.length > 1) total.classList.add("asset-total-marked");
        const totalHeading = el("h3", valuation.complete ? "总资产" : "已估值合计");
        total.title = snapshot.schema >= 4 ? "游戏原生市场价格估值，包含房屋、技能和公会共享神龛的重建价值" : "游戏原生市场价格估值，包含房屋重建价值；该记录未采集技能和神龛";
        summary.replaceChildren(totalHeading, total);
      }

      if (!overview.hidden) {
        if (nextOverviewSig !== overviewSignature) {
          overviewSignature = nextOverviewSig;
          let unclaimedKnown = 0, unclaimedItems = 0;
          for (let i = 0; i < valuation.lines.length; i++) {
            const l = valuation.lines[i];
            if (l.category === "market" && (l.location === "待领取金币" || l.location === "待领取物品")) {
              unclaimedItems++;
              if (l.subtotal > 0) unclaimedKnown += l.subtotal;
            }
          }

          const cashShare = valuation.knownTotal > 0 && valuation.totals.cash != null ? `${(valuation.totals.cash / valuation.knownTotal * 100).toFixed(1)}%` : "—";
          const cashLabel = el("span", null, "asset-metric-label");
          cashLabel.append(app.itemUI.identity({ itemHrid: core.coin }, base, "金币余额"));
          cashSummary.replaceChildren(cashLabel, el("strong", money(valuation.totals.cash)), el("p", `${valuation.complete ? "占总资产" : "占已知价值"} ${cashShare}`, "asset-metric-scope"));

          marketMini.replaceChildren();
          const marketJump = el("button", `市场挂单 ${money(valuation.totals.market)} →`);
          marketJump.type = "button";
          marketJump.onclick = () => { category = "market"; quickLens = unclaimedItems ? "unclaimed" : "all"; page = 0; query.value = ""; showView("details"); filterButtons.market?.focus(); };
          marketMini.append(marketJump);
          if (unclaimedItems > 0) {
            marketMini.append(el("span", unclaimedKnown > 0 ? `待领 ${money(unclaimedKnown)}` : `${unclaimedItems} 项待领`, "asset-unclaimed-badge"));
          }

          const compositionColors = app.styles.categoryColors;
          let allocationEnd = 0, liquidSum = 0, sunkSum = 0;
          const allocationStops = [];
          dnaTrack.replaceChildren();
          for (const [id, title] of Object.entries(labels)) {
            const value = valuation.totals[id], percent = valuation.knownTotal > 0 && value != null ? value / valuation.knownTotal * 100 : null;
            if (value > 0) {
              if (sunkIds.has(id)) sunkSum += value; else liquidSum += value;
            }
            if (percent > 0) {
              const start = allocationEnd; allocationEnd = Math.min(100, allocationEnd + percent);
              allocationStops.push(`${compositionColors[id]} ${start}% ${allocationEnd}%`);
              const seg = el("div", null, `asset-dna-seg${sunkIds.has(id) ? " asset-dna-seg-sunk" : ""}`);
              seg.style.width = `${percent}%`; seg.style.backgroundColor = compositionColors[id];
              seg.title = `${title}：${money(value)} (${percent.toFixed(1)}%)`;
              dnaTrack.append(seg);
            }
            let row = distributionButtons[id];
            if (!row) {
              row = el("button", null, "asset-distribution-row"); row.type = "button"; row.dataset.distributionCategory = id;
              row.onclick = () => { category = id; quickLens = "all"; page = 0; query.value = ""; showView("details"); filterButtons[id]?.focus(); };
              distributionButtons[id] = row; distributionList.append(row);
            }
            const label = el("span", null, "asset-distribution-name");
            if (id === "cash") label.append(app.itemUI.identity({ itemHrid: core.coin }, base, title)); else label.textContent = title;
            const amount = el("strong", value == null ? "未采集" : money(value) + (valuation.categoryComplete[id] ? "" : " + 未估值"));
            const share = el("span", percent == null ? "—" : `${percent.toFixed(1)}%`, "asset-share");
            const track = el("span", null, "asset-distribution-track"), fill = el("span");
            track.setAttribute("aria-hidden", "true"); fill.style.width = `${Math.max(0, Math.min(100, percent || 0))}%`; fill.style.background = compositionColors[id]; track.append(fill);
            row.dataset.zero = String(value === 0);
            row.style.setProperty("--category-color", compositionColors[id]);
            row.replaceChildren(label, amount, share, track);
            row.title = `查看${title}明细`;
          }

          const liquidPct = valuation.knownTotal > 0 ? `${(liquidSum / valuation.knownTotal * 100).toFixed(1)}%` : "—";
          const sunkPct = valuation.knownTotal > 0 ? `${(sunkSum / valuation.knownTotal * 100).toFixed(1)}%` : "—";
          dnaSummary.replaceChildren(
            el("span", `● 可支配流通 ${money(core.amount(liquidSum))} (${liquidPct})`, "asset-dna-liquid"),
            el("span", `▨ 基建沉淀 ${money(core.amount(sunkSum))} (${sunkPct})`, "asset-dna-sunk-label")
          );

          allocationRing.style.background = allocationStops.length ? `conic-gradient(${allocationStops.join(",")})` : "var(--assets-line)";
          const collected = Object.values(valuation.totals).filter(value => value != null).length;
          allocationLabel.replaceChildren(el("strong", `${collected} 类`), el("span", valuation.knownTotal > 0 ? valuation.complete ? "资产构成" : "已知价值构成" : "暂无已知价值"));
          const largestCategory = valuation.knownTotal > 0 ? Object.keys(labels).filter(id => valuation.totals[id] > 0).sort((a, b) => valuation.totals[b] - valuation.totals[a])[0] : null;
          largest.replaceChildren(
            el("span", valuation.complete ? "最大类别" : "已知价值最多"),
            el("strong", labels[largestCategory] || "—"),
            el("span", largestCategory ? `${(valuation.totals[largestCategory] / valuation.knownTotal * 100).toFixed(1)}%` : "—", "asset-allocation-percent"),
            el("small", largestCategory ? money(valuation.totals[largestCategory]) : "暂无已知价值")
          );
          if (largestCategory) largest.style.setProperty("--category-color", compositionColors[largestCategory]);
        }

        if (nextOverviewSig !== holdingsSignature) {
          const leading = valuation.lines.filter(line => line.category !== "houses" && line.itemHrid !== core.coin && line.subtotal != null && line.subtotal > 0).sort((a, b) => b.subtotal - a.subtotal).slice(0, 5);
          holdingsBody.replaceChildren(leading.length ? table(leading, base, "asset-holding-table") : el("p", "暂无已估值物品。", "asset-empty"));
          holdingsSignature = nextOverviewSig;
        }
      }

      if (!progressionView.hidden) renderProgression(valuation, base, namesKey);
      if (detailView.hidden) return;

      for (const [id, title] of [["all", "全部"], ...Object.entries(labels)]) {
        if (!filterButtons[id]) {
          const btn = el("button"); btn.type = "button"; btn.dataset.assetCategory = id;
          btn.onclick = () => { category = id; quickLens = "all"; page = 0; render(); };
          filterButtons[id] = btn; categories.append(btn);
        }
        filterButtons[id].setAttribute("aria-pressed", String(category === id));
      }
      for (const [id, btn] of Object.entries(quickButtons)) btn.setAttribute("aria-pressed", String(quickLens === id));

      const sig = `${snapshot.fingerprint}|${snapshot.rulesId}|${namesKey}|${category}|${quickLens}|${query.value}|${sort.value}|${page}|${base}`;
      if (sig === tableSignature) return;
      tableSignature = sig;

      const countsByCat = { all: valuation.houses.length, cash: 0, inventory: 0, equipped: 0, other: 0, market: 0, houses: valuation.houses.length, abilities: 0, shrines: 0 };
      for (let i = 0; i < valuation.lines.length; i++) {
        const cat = valuation.lines[i].category;
        countsByCat[cat] = (countsByCat[cat] || 0) + 1;
        if (cat !== "houses") countsByCat.all++;
      }

      for (const [id, title] of [["all", "全部"], ...Object.entries(labels)]) {
        const badge = el("span", String(countsByCat[id] ?? 0), "asset-cat-count"); badge.setAttribute("aria-hidden", "true");
        if (id === "cash") filterButtons[id].replaceChildren(app.itemUI.identity({ itemHrid: core.coin }, base, title), badge);
        else filterButtons[id].replaceChildren(document.createTextNode(title), badge);
      }

      for (const detailsNode of results.querySelectorAll("details[data-room]")) { if (detailsNode.open) roomOpen.add(detailsNode.dataset.room); else roomOpen.delete(detailsNode.dataset.room); }
      const scroll = results.querySelector(".asset-scroll"), x = scroll?.scrollLeft || 0, y = scroll?.scrollTop || 0;
      const search = query.value.trim().toLowerCase();
      const matches = row => !search || `${state.names?.[row.itemHrid] || row.name} ${row.itemHrid}`.toLowerCase().includes(search);
      const matchesQuick = row => quickLens === "all"
        || (quickLens === "sellable" && row.category === "inventory" && config.items?.[row.itemHrid]?.isTradable === true)
        || (quickLens === "unclaimed" && (row.location === "待领取金币" || row.location === "待领取物品"))
        || (quickLens === "unpriced" && row.subtotal == null);

      results.replaceChildren();
      if (category === "houses") {
        const houses = el("div", null, "asset-houses");
        const matchedHouses = valuation.houses.filter(h => !search || `${roomLabel(h)} ${h.houseRoomHrid}`.toLowerCase().includes(search) || h.lines.some(matches));
        const houseSum = matchedHouses.reduce((s, h) => s + (h.known || 0), 0);
        filterSummary.textContent = `房屋 ${matchedHouses.length} 间 · 重建小计 ${money(core.amount(houseSum))}`;
        for (const house of matchedHouses) {
          const detailsNode = el("details"); detailsNode.dataset.room = house.houseRoomHrid; detailsNode.open = roomOpen.has(house.houseRoomHrid);
          detailsNode.append(el("summary", `${roomLabel(house)} · ${house.level ?? "未知"} 级 · ${money(house.known)}${house.complete ? "" : " + 未估值"}`));
          const lineByKey = new Map();
          for (let i = 0; i < house.lines.length; i++) lineByKey.set(core.key(house.lines[i]), house.lines[i]);
          let houseBuilt = false;
          const buildHouseBody = () => {
            if (houseBuilt) return;
            houseBuilt = true;
            detailsNode.append(table(house.lines, base));
            for (const level of house.levels) {
              const detail = el("details"); detail.append(el("summary", `${level.level - 1} → ${level.level} 级材料`));
              let levelBuilt = false;
              detail.ontoggle = () => {
                if (!detail.open || levelBuilt) return;
                levelBuilt = true;
                detail.append(table(level.materials.filter(row => row.count !== 0).map(row => {
                  const priceLine = lineByKey.get(core.key(row));
                  return { ...priceLine, ...row, subtotal: row.count != null && priceLine?.price != null ? core.amount(row.count * priceLine.price) : null };
                }), base));
              };
              detailsNode.append(detail);
            }
          };
          if (detailsNode.open) buildHouseBody();
          detailsNode.ontoggle = () => {
            if (detailsNode.open) { roomOpen.add(house.houseRoomHrid); buildHouseBody(); }
            else roomOpen.delete(house.houseRoomHrid);
          };
          houses.append(detailsNode);
        }
        results.append(houses.children.length ? houses : el("p", "没有符合条件的已建造房屋。", "asset-empty")); pager.hidden = true;
      } else {
        const lines = valuation.lines.filter(row => (category === "all" || row.category === category) && matches(row) && matchesQuick(row));
        let filteredKnown = 0, filteredUnpriced = 0;
        for (let i = 0; i < lines.length; i++) {
          if (lines[i].subtotal == null) filteredUnpriced++;
          else filteredKnown += lines[i].subtotal;
        }
        filterSummary.textContent = `筛选 ${lines.length} 项 · 小计 ${money(core.amount(filteredKnown))}${filteredUnpriced ? ` · ${filteredUnpriced} 项未估值` : ""}`;
        lines.sort((a, b) => sort.value === "name" ? zhCollator.compare(state.names?.[a.itemHrid] || a.name, state.names?.[b.itemHrid] || b.name) : sort.value === "missing" && (a.subtotal == null) !== (b.subtotal == null) ? (a.subtotal == null ? -1 : 1) : (b.subtotal ?? -1) - (a.subtotal ?? -1));
        const pages = Math.max(1, Math.ceil(lines.length / 100)); page = Math.min(page, pages - 1);
        results.append(lines.length ? table(lines.slice(page * 100, (page + 1) * 100), base) : el("p", "没有符合条件的资产。", "asset-empty"));
        pager.hidden = !lines.length; prev.disabled = page === 0; next.disabled = page >= pages - 1; pageLabel.textContent = `第 ${page + 1} / ${pages} 页 · ${lines.length} 项`;
      }
      const nextScroll = results.querySelector(".asset-scroll"); if (nextScroll) { nextScroll.scrollLeft = x; nextScroll.scrollTop = y; }
    }

    samplingControls.onsubmit = event => {
      event.preventDefault();
      try { onSamplingChange(Number(samplingInput.value)); render(); }
      catch (cause) { samplingStatus.textContent = `周期未保存：${cause.message}；原设置继续生效。`; }
    };
    query.oninput = sort.onchange = () => { page = 0; render(); };
    prev.onclick = () => { page = Math.max(0, page - 1); render(); }; next.onclick = () => { page++; render(); };
    refresh.onclick = async () => { refresh.disabled = true; try { await onRefresh(); } catch (e) { warning.textContent = e.message; } finally { refresh.disabled = false; } };
    exportButton.onclick = async () => {
      exportButton.disabled = true;
      try {
        const data = await onExport(); const blob = new Blob([JSON.stringify(data)], { type: "application/json" });
        const url = URL.createObjectURL(blob), link = el("a"); link.href = url; link.download = `mwi-assets-${data.scope.server}-${data.scope.characterId}-${Date.now()}.json`;
        link.click(); root.setTimeout(() => URL.revokeObjectURL(url), 30000); importStatus.textContent = `已导出 ${data.snapshots.length} 条资产快照。`;
      } catch (e) { importStatus.textContent = `导出失败：${e.message}`; } finally { exportButton.disabled = false; }
    };
    file.onchange = async () => {
      importData = null; apply.hidden = true; const selected = file.files[0]; if (!selected) return;
      file.disabled = true;
      try {
        if (selected.size > 512 * 1024 * 1024) throw new Error("请选择不超过 512 MB 的资产备份");
        importStatus.textContent = "正在校验备份，完成前不会写入数据…";
        const data = JSON.parse(await selected.text()), preview = await onImport(data, false);
        importData = data; apply.hidden = false; importStatus.textContent = `${preview.server} · 角色 ${preview.characterId} · ${preview.count} 条快照。合并会去重，并保留较新的当前记录。`;
      } catch (e) { importStatus.textContent = `无法读取备份：${e.message}`; }
      finally { file.disabled = false; }
    };
    apply.onclick = async () => {
      if (!importData) return; apply.disabled = true;
      try { const result = await onImport(importData, true); importStatus.textContent = `已合并 ${result.count} 条快照；重复记录不会增加。`; importData = null; apply.hidden = true; file.value = ""; }
      catch (e) { importStatus.textContent = `导入失败，未写入数据：${e.message}`; } finally { apply.disabled = false; }
    };
    return {
      element,
      render,
      update(value) { state = value; if (!element.hidden) render(); },
      destroy() { stopped = true; state = {}; importData = null; cachedValuation = null; roomOpen.clear(); historyView.destroy(); }
    };
  }
  app.assetUI = Object.freeze({ create });
})(globalThis);


// ---- source/runtime/application.js ----
(function initAssetsApplication(root) {
  "use strict";
  const app = root.MWILayuAssetsPlugin, { core, store, sampling } = root.MWILayuAssets;
  function create() {
    let db = null, dbOpening = null, stopped = false, pending = null, scheduled = 0, currentScope = null, leased = false;
    let snapshot = null, config = null, savedAt = null, error = "", live = false, configText = null, preparedRules = null, rulesCheckedAt = 0, lastStateKey = "";
    let signature = "", nativeHost = null, syncPending = false, validatedImport = null;
    let historyData = null, historyError = "", historyRevision = 0, historyAt = 0, historyPending = null, historyDirty = true;
    let samplingMinutes = sampling.read();
    const ownerId = root.crypto.randomUUID();
    const server = `${/^test\./.test(root.location.hostname) ? "api-test" : "api"}.${root.location.hostname.includes("milkywayidlecn") ? "milkywayidlecn" : "milkywayidle"}.com`;
    let storageUsage = null, usageAt = 0;
    const names = {}, attemptedNames = new Set(), retriedNames = new Set();
    let namesRevision = 0, namesPending = false, nextNamesAt = 0, resolvedNamesKey = "";
    const native = root.MWILayuAssets.nativePrices.create({ decompress: app.wageLZ.decompressFromUTF16, onChange: schedule });
    const view = app.assetUI.create({ onRefresh: refresh, onExport: exportBackup, onImport: importBackup, onSamplingChange: changeSampling });
    const element = view.element;
    const isClosedDbError = cause => cause?.name === "InvalidStateError" || /closing|closed/i.test(cause?.message || "");
    function resetDb(target = db) {
      if (target && db === target) { try { db.close(); } catch (_) {} db = null; }
    }
    function attachDb(value) {
      if (stopped) { value.close(); return null; }
      db = value;
      const prevVersionChange = value.onversionchange;
      value.onversionchange = event => { prevVersionChange?.(event); resetDb(value); };
      value.onclose = () => resetDb(value);
      return value;
    }
    function ensureDb() {
      if (db) return Promise.resolve(db);
      if (stopped) return Promise.resolve(null);
      if (!dbOpening) {
        dbOpening = store.open().then(attachDb).catch(cause => {
          error = `资产保存不可用：${cause.message}。请检查浏览器存储权限并刷新。`;
          render();
          return null;
        }).finally(() => { dbOpening = null; });
      }
      return dbOpening;
    }

    function render() {
      if (stopped) return;
      const nativeCheckedAt = native.checkedAt ? native.checkedAt() : native.state().observedAt;
      const signatureNext = [
        snapshot?.id || "", snapshot?.fingerprint || "", snapshot?.rulesId || "",
        savedAt ?? "", error, live, namesRevision,
        storageUsage?.usage ?? "", storageUsage?.quota ?? "",
        historyRevision, historyError, samplingMinutes
      ].join("|");
      if (signatureNext === signature) return;
      signature = signatureNext;
      view.update({ snapshot, config, savedAt, error, live, names, namesRevision, nativeCheckedAt, storageUsage, historyData, historyRevision, historyError, samplingMinutes, loadHistoryEntry });
    }

    ensureDb();

    async function loadHistory(force = false) {
      if (historyPending) { if (force) { await historyPending; return loadHistory(true); } return historyPending; }
      const activeDb = await ensureDb();
      if (stopped || !activeDb || !currentScope || element.hidden || !force && (!historyDirty || Date.now() - historyAt < 60000)) return;
      const scope = currentScope; historyAt = Date.now(); historyDirty = false;
      const showProgress = result => {
        if (!stopped && currentScope === scope) { historyData = result; historyError = ""; historyRevision++; render(); }
      };
      historyPending = store.readHistory(activeDb, scope, { summaries: true, cancelled: () => stopped || currentScope !== scope,
        onProgress: showProgress }).then(result => {
        if (!stopped && currentScope === scope) { historyData = result; historyError = ""; historyRevision++; render(); }
      }).catch(cause => {
        if (isClosedDbError(cause)) resetDb(activeDb);
        if (!stopped && currentScope === scope && cause.name !== "AbortError") { historyError = `历史记录读取失败：${cause.message}，请重新采集后重试。`; historyDirty = true; historyAt = 0; render(); }
      }).finally(() => { historyPending = null; if (!stopped && currentScope !== scope) loadHistory(true); });
      return historyPending;
    }

    async function loadHistoryEntry(id) {
      const activeDb = await ensureDb();
      if (!activeDb || !currentScope || stopped) throw new Error("当前角色不可用");
      const scope = currentScope;
      let entry;
      try { entry = await store.readSnapshot(activeDb, scope, id); }
      catch (cause) {
        if (!isClosedDbError(cause)) throw cause;
        resetDb(activeDb);
        const reopened = await ensureDb();
        if (!reopened || stopped || currentScope !== scope) throw cause;
        entry = await store.readSnapshot(reopened, scope, id);
      }
      if (stopped || currentScope !== scope) throw new Error("角色已切换，请重新选择记录");
      return entry;
    }

    async function loadSaved(withHistory = true) {
      const activeDb = await ensureDb();
      if (syncPending || !activeDb || !currentScope || stopped) return;
      syncPending = true;
      const scope = currentScope;
      try {
        const result = await store.readLatest(activeDb, scope);
        if (!stopped && currentScope === scope && result) {
          if (!snapshot || result.observedAt >= snapshot.observedAt) {
            if (snapshot?.id !== result.snapshot.id) { live = false; lastStateKey = ""; }
            snapshot = result.snapshot; config = result.config; savedAt = result.snapshot.observedAt; render();
          } else if (!savedAt || result.snapshot.observedAt > savedAt) {
            savedAt = result.snapshot.observedAt; render();
          }
        }
      } catch (cause) {
        if (isClosedDbError(cause)) resetDb(activeDb);
        error = `资产同步失败：${cause.message}`; render();
      }
      finally { syncPending = false; if (withHistory) loadHistory(); }
    }

    const connection = store.connect(() => { historyDirty = true; historyAt = 0; loadSaved(); });

    async function readRules(force = false) {
      // Real game initClientData is ~1 MB compressed; cache reads across ticks while small test fixtures re-read directly.
      if (!force && preparedRules && configText && configText.length > 8192 && Date.now() - rulesCheckedAt < 300000) {
        return preparedRules;
      }
      const raw = root.localStorage.getItem("initClientData") || "";
      rulesCheckedAt = Date.now();
      if (raw !== configText || !preparedRules) {
        if (!raw) throw new Error("尚未收到游戏物品与房屋配置");
        const parsed = JSON.parse(raw.trimStart().startsWith("{") ? raw : app.wageLZ.decompressFromUTF16(raw) || raw);
        const fixedPrices = Object.fromEntries(Object.keys(parsed.itemDetailMap || {}).filter(hrid => /^\/items\/trainee_[a-z0-9_]+_charm$/.test(hrid)).map(hrid => [hrid, 250000]));
        const cleanRules = core.rules({ ...parsed, fixedPrices });
        const nextId = await core.digest(cleanRules);
        if (preparedRules && preparedRules.id !== nextId) {
          attemptedNames.clear(); retriedNames.clear(); resolvedNamesKey = ""; nextNamesAt = 0;
        }
        preparedRules = { id: nextId, data: cleanRules };
        configText = raw;
      }
      return preparedRules;
    }

    function resolveNames() {
      if (!snapshot || !config || namesPending || Date.now() < nextNamesAt) return;
      const currentKey = `${snapshot.fingerprint}|${snapshot.rulesId}`;
      if (currentKey === resolvedNamesKey) return;
      const missing = [], seen = new Set();
      for (const row of core.references(snapshot, config)) {
        const hrid = row.itemHrid;
        if (!names[hrid] && !attemptedNames.has(hrid) && !seen.has(hrid)) {
          seen.add(hrid);
          missing.push(hrid);
        }
      }
      if (!missing.length) { resolvedNamesKey = currentKey; return; }
      const batch = missing.slice(0, 1000);
      namesPending = true; nextNamesAt = Date.now() + 30000;
      app.gameBridge.itemNames(batch).then(found => {
        if (stopped) return;
        if (found && Object.keys(found).length) {
          for (let i = 0; i < batch.length; i++) attemptedNames.add(batch[i]);
          Object.assign(names, found); namesRevision++; render();
        } else {
          for (let i = 0; i < batch.length; i++) {
            const hrid = batch[i];
            if (retriedNames.has(hrid)) attemptedNames.add(hrid);
            else retriedNames.add(hrid);
          }
        }
      }).catch(() => {}).finally(() => { namesPending = false; });
    }

    function refreshStorageUsage() {
      if (!root.navigator?.storage?.estimate || Date.now() - usageAt <= 60000) return;
      usageAt = Date.now();
      root.navigator.storage.estimate().then(value => { if (!stopped && Number.isFinite(value.usage) && value.quota > 0) { storageUsage = value; render(); } }).catch(() => {});
    }

    async function capture(force = false) {
      if (stopped) return;
      if (pending) { if (!force) return pending; await pending; return capture(true); }
      samplingMinutes = sampling.read();
      pending = (async () => {
        let activeDb = null;
        try {
          const response = await app.gameBridge.request({ action: "asset-state" });
          if (stopped) return;
          if (!response.accepted || !response.assetState) {
            currentScope = null; snapshot = null; config = null; savedAt = null; live = false; lastStateKey = "";
            historyData = null; historyRevision++; historyError = ""; historyAt = 0; historyDirty = true;
            attemptedNames.clear(); retriedNames.clear(); resolvedNamesKey = ""; nextNamesAt = 0;
            error = "尚未读取到当前角色，请进入游戏后重试。"; render(); return;
          }
          const state = response.assetState, nextScope = core.scope({ server, characterId: state.characterId });
          if (!currentScope || currentScope.server !== nextScope.server || currentScope.characterId !== nextScope.characterId) {
            currentScope = nextScope; snapshot = null; config = null; savedAt = null; live = false; lastStateKey = ""; error = "";
            historyData = null; historyRevision++; historyError = ""; historyAt = 0; historyDirty = true;
            attemptedNames.clear(); retriedNames.clear(); resolvedNamesKey = ""; nextNamesAt = 0;
            render();
          }
          activeDb = await ensureDb();
          if (stopped) return;
          if (!snapshot && activeDb) await loadSaved(false);
          native.readGameCache();
          if (stopped) return;
          const nextRules = await readRules(force), nextConfig = nextRules.data, quotes = {}, nativeMarket = native.state();
          if (stopped) return;
          if (!nativeMarket.observedAt && snapshot?.nativeMarket?.observedAt) {
            live = false; lastStateKey = "";
            error = nativeMarket.error ? `游戏原生价格更新失败：${nativeMarket.error}，显示上次记录。` : "正在更新游戏原生价格，先显示上次记录。";
            render(); resolveNames(); loadHistory(); return;
          }
          const dueToSave = Boolean(activeDb && nativeMarket.observedAt && (!savedAt || Date.now() - savedAt >= samplingMinutes * 60000));
          const nextStateKey = JSON.stringify([currentScope, state.items, state.rooms, state.listings, state.abilities, state.shrines, nativeMarket.version, nativeMarket.observedAt, nativeMarket.error, nextRules.id, Boolean(activeDb)]);
          if (!force && live && snapshot && nextStateKey === lastStateKey && !dueToSave) {
            resolveNames(); loadHistory(); return;
          }
          for (const row of core.references(state, nextConfig)) {
            quotes[core.key(row)] = { ask: null, bid: null, at: null, source: "", stale: false, native: native.quote(row) };
          }
          const prepared = await store.prepare({ schema: 4, ...currentScope, ...state, quotes, nativeMarket }, nextConfig, nextRules);
          if (stopped) return;
          snapshot = prepared.record; config = prepared.config.data; live = true; lastStateKey = nextStateKey;
          error = activeDb ? (nativeMarket.error ? `游戏原生价格更新失败：${nativeMarket.error}，保留已验证价格。` : !nativeMarket.observedAt ? "正在读取游戏原生价格，缺价资产暂不估值。" : "") : "资产当前仅在内存中，保存不可用；请检查存储权限并刷新。";
          render();
          if (activeDb && nativeMarket.observedAt && (force || dueToSave)) {
            const canWrite = force || await store.lease(activeDb, ownerId, currentScope);
            if (canWrite) {
              if (!force) leased = true;
              const result = await store.savePrepared(activeDb, prepared, false, { intervalMs: samplingMinutes * 60000, force });
              savedAt = result.savedAt ?? null;
              if (result.saved) { historyDirty = true; historyAt = 0; connection.announce(); }
              refreshStorageUsage();
            } else {
              await loadSaved(false);
            }
          } else if (!element.hidden) {
            refreshStorageUsage();
          }
          render(); resolveNames(); loadHistory();
        } catch (cause) {
          if (isClosedDbError(cause)) resetDb(activeDb);
          live = false; lastStateKey = "";
          error = `资产采集或保存失败：${cause.message}。请点击重新采集；已有保存记录不会被删除。`;
          await loadSaved(); render();
        }
      })().finally(() => { pending = null; });
      return pending;
    }

    function schedule() {
      if (stopped || scheduled) return;
      if (element.hidden && savedAt && Date.now() - savedAt < samplingMinutes * 60000) return;
      scheduled = root.setTimeout(() => { scheduled = 0; capture(); }, 300);
    }
    function changeSampling(minutes) {
      samplingMinutes = sampling.save(minutes); render(); schedule();
    }
    function syncStorage(event) {
      if (event.key === "initClientData" || event.key === null) rulesCheckedAt = 0;
      if (event.key === sampling.key || event.key === null) { samplingMinutes = sampling.read(); render(); schedule(); }
    }
    async function refresh() { await native.refresh(); await capture(true); await loadHistory(true); }
    async function exportBackup() {
      const activeDb = await ensureDb();
      if (!activeDb || !currentScope) throw new Error("暂无可导出的已保存角色数据");
      try { return await store.exportData(activeDb, currentScope); }
      catch (cause) {
        if (!isClosedDbError(cause)) throw cause;
        resetDb(activeDb);
        const reopened = await ensureDb();
        if (!reopened) throw cause;
        return store.exportData(reopened, currentScope);
      }
    }
    async function importBackup(data, apply) {
      const activeDb = await ensureDb();
      if (!activeDb) throw new Error("资产数据库不可用，请刷新后重试");
      if (!apply) {
        validatedImport = null;
        const result = await store.validateImport(data);
        validatedImport = { data, result };
        return { ...result.owner, count: result.prepared.length };
      }
      const cached = validatedImport && validatedImport.data === data ? validatedImport.result : null;
      validatedImport = null;
      let result;
      try { result = await store.importData(activeDb, data, cached); }
      catch (cause) {
        if (!isClosedDbError(cause)) throw cause;
        resetDb(activeDb);
        const reopened = await ensureDb();
        if (!reopened) throw cause;
        result = await store.importData(reopened, data, cached);
      }
      historyDirty = true; historyAt = 0;
      connection.announce(); await loadSaved(); await loadHistory(true); return result;
    }

    const panel = { element, resumeNative() { element.hidden = false; }, hideNative() { element.hidden = true; }, openNative() {
      element.hidden = false; view.render();
      const priceAt = native.checkedAt ? native.checkedAt() : native.state().observedAt;
      if (!priceAt || Date.now() - priceAt >= 60000) native.refresh().finally(schedule);
      capture(); loadHistory();
    },
      mountNative(host) { nativeHost = host; element.hidden = true; host.append(element); },
      isNativeMounted() { return element.isConnected && element.parentElement === nativeHost; },
      restoreOverlay() { nativeHost = null; element.hidden = true; root.document.body.append(element); }, disableFallback() {}, enableFallback() {}, open() {} };
    const sidebar = app.sidebarIntegration.createController({ panel, i18n: { language: "zh", t: () => "资产助手" },
      owner: "mwi-assets", tabMarker: "mwiAssetsTab", displayKey: "mwiAssetsPreviousDisplay",
      isOwnedTab: node => node?.dataset?.mwiAssetsTab === "true" && !node.id && !app.sidebarIntegration.hasForeignIdentity(node),
      isOwnedPanel: node => node?.id === "mwi-assets-panel" });
    sidebar.start();
    root.document.addEventListener("mwi-assets:observe:v1", schedule);
    root.addEventListener("storage", syncStorage);
    const interval = root.setInterval(schedule, 5000);
    const priceInterval = root.setInterval(() => {
      if (element.hidden && savedAt && Date.now() - savedAt < Math.max(0, samplingMinutes * 60000 - 60000)) return;
      native.refresh().finally(schedule);
    }, 60000);
    native.refresh().finally(schedule);
    capture();
    return { schedule, capture, destroy() {
      stopped = true; root.clearTimeout(scheduled); root.clearInterval(interval); root.clearInterval(priceInterval);
      root.document.removeEventListener("mwi-assets:observe:v1", schedule);
      root.removeEventListener("storage", syncStorage);
      validatedImport = null; preparedRules = null; configText = null;
      attemptedNames.clear(); retriedNames.clear();
      native.destroy(); connection.close(); sidebar.destroy(); view.destroy(); element.remove();
      Promise.allSettled([pending, historyPending]).finally(async () => {
        if (db) { try { if (leased && currentScope) await store.lease(db, ownerId, currentScope, Date.now(), true); } catch (_) {} finally { resetDb(db); } }
      });
    } };
  }
  app.assetApplication = Object.freeze({ create });
})(globalThis);


// ---- source/ui/planner-game-reader.js ----
// Generated from the planning assistant's web/game-reader.js by scripts/sync-plugin-game-reader.mjs.
(function () {
  "use strict";
  const userscriptPage = typeof unsafeWindow === "undefined" ? globalThis : unsafeWindow;
  const pageWindow = userscriptPage.wrappedJSObject || userscriptPage;
  function mixedCombatSlots(rows, category) {
    const result = { food: Array(3).fill(null), drinks: Array(3).fill(null) };
    const pending = [];
    for (const item of rows) {
      const id = typeof item === "string" ? item : (item?.itemHrid ?? item?.hrid);
      const field = category(id);
      if (!field) continue;
      const slots = result[field];
      const index = item?.slotIndex;
      if (Number.isInteger(index) && index >= 0 && index < 3) slots[index] = id;
      else pending.push({ slots, id });
    }
    for (const { slots, id } of pending) {
      const index = slots.indexOf(null);
      if (index >= 0) slots[index] = id;
    }
    return result;
  }
  var KNOWN_HRIDS = {},
    UNIQUE_TO_BUFF = {};
  for (const [u, k, base, step] of [
    ["experience", "experience", 0.2, 0.005],
    ["combat", "combat_drop_quantity", 0.2, 0.005],
    ["gathering", "gathering_quantity", 0.2, 0.005],
    ["production", "production_efficiency", 0.14, 0.003],
    ["enhancing", "enhancing_speed", 0.2, 0.005]
  ]) {
    const hrid = (KNOWN_HRIDS[k] = "/community_buff_types/" + k);
    UNIQUE_TO_BUFF["/buff_uniques/" + u + "_community_buff"] = { hrid, base, step };
  }
  var ALLOWED_SLOTS = new Set(
    "head,body,legs,feet,hands,weapon,off_hand,pouch,back,neck,earrings,ring,charm,belt".split(",")
  );
  var ks = new Set([...ALLOWED_SLOTS, "trinket"]);
  var MONSTER_TAILS =
    "cyclops,dryad,frost_sniper,giant_mantis,giant_scorpion,mimic,pyre_hunter,salamander,shadow_archer,siren".split(
      ","
    );
  var LIFE_SKILL_TAILS =
    "milking,foraging,woodcutting,cheesesmithing,crafting,tailoring,cooking,brewing,alchemy,enhancing".split(",");
  var upgradeFieldMap =
    "damage:CombatDamage,attack_speed:AttackSpeed,cast_speed:CastSpeed,critical_rate:CriticalRate,experience:Experience,skilling_speed:SkillActionSpeed,skilling_efficiency:SkillingEfficiency,skilling_success:SkillingSuccess,skilling_double_progress:SkillingDoubleProgress"
      .split(",")
      .map((p) => {
        const [k, f] = p.split(":");
        return [k, "labyrinth" + f + "Level"];
      });
  var TIER_KEYS = "beginner,novice,adept,veteran,elite,champion".split(",");
  var achTierSet = new Set(TIER_KEYS);
  var achRe = /^\/buff_uniques\/achievement_(beginner|novice|adept|veteran|elite|champion)_/;
  var shRe = /^\/guild_buffs\/([a-z0-9_]+)_(?:combat|skilling)$/;
  var shaK = (() => {
    const k = [];
    for (let n = 2; k.length < 64; n++) {
      let p = 1;
      for (let d = 2; d * d <= n; d++)
        if (n % d === 0) {
          p = 0;
          break;
        }
      if (p) k.push(Math.floor((Math.cbrt(n) % 1) * 4294967296));
    }
    return k;
  })();
  var mEnc = mEnc || null,
    mFib = mFib || null,
    mNod = mNod || null,
    mPrf = mPrf || new Map();

  function plannerCharacterName(character) {
    return (
      [
        character?.characterName,
        character?.name,
        character?.displayName,
        character?.playerName,
        character?.character?.name,
        character?.character?.characterName,
        character?.player?.name
      ]
        .find((name) => typeof name === "string" && name.trim())
        ?.trim()
        .slice(0, 64) || ""
    );
  }

  function gameFibers(element) {
    const node = element?.wrappedJSObject || element;
    return node
      ? Object.getOwnPropertyNames(node)
          .filter((key) => /^__react(?:Fiber|Container|InternalInstance)\$/.test(key))
          .map((key) => node[key])
      : [];
  }

  function findMwiGameState(lang = globalThis.document?.documentElement?.lang) {
    const english = /^en(?:-|$)/i.test(lang || "");
    const host = String(location.hostname || "")
      .toLowerCase()
      .replace(/^www\./, "");
    if (location.protocol !== "https:" || !/^(?:test\.)?milkywayidle(?:cn)?\.com$/.test(host))
      throw Error(english ? "Open this bookmark on a Milky Way Idle game page." : "请在银河奶牛游戏页面读取。");
    const doc = pageWindow.document || document;
    const characterOf = (s) => s?.character ?? s?.characterDTO ?? s?.characterInfo;
    const valid = (fiber) => {
      const s = fiber?.stateNode?.state;
      return characterOf(s)?.id &&
        !s.isLoading &&
        !s.isFullDisconnected &&
        s.characterItemMap &&
        (s.characterSkillMap || s.characterSkills)
        ? s
        : null;
    };
    let state;
    const cf = mFib?.deref?.();
    if (cf && !(mNod?.deref?.()?.isConnected === true && (state = valid(cf)))) mFib = mNod = null;
    const cache = (f, n) => {
      if (typeof WeakRef < "u" && n?.isConnected === true) {
        mFib = new WeakRef(f);
        mNod = new WeakRef(n);
      }
    };
    if (!state) {
      for (const node of doc.querySelectorAll('[class*="GamePage_gamePage"], [class^="GamePage"]')) {
        for (let f of gameFibers(node)) {
          for (let depth = 0; f && depth < 64; depth++, f = f.return)
            if ((state = valid(f))) {
              cache(f, node);
              break;
            }
          if (state) break;
        }
        if (state) break;
      }
    }
    for (const game of state ? [] : [pageWindow.mwiHelper?.game, pageWindow.mwi?.game]) {
      state = valid({ stateNode: { state: game?.state ?? game } });
      if (state) break;
    }
    if (!state) {
      const root = doc.getElementById("root"),
        rawRoot = root?.wrappedJSObject || root,
        seen = new Set();
      const queue = [
        ...gameFibers(root),
        rawRoot?._reactRootContainer,
        rawRoot?._reactRootContainer?._internalRoot
      ].filter(Boolean);
      if (!queue.length && doc.querySelectorAll) {
        for (const el of doc.querySelectorAll("div")) {
          const c = (el?.wrappedJSObject || el)?._reactRootContainer;
          if (c) queue.push(c);
        }
      }
      for (let i = 0; i < queue.length && seen.size < 50000; i++) {
        const f = queue[i];
        if (!f || seen.has(f)) continue;
        seen.add(f);
        if ((state = valid(f))) {
          cache(f, root);
          break;
        }
        for (const n of [f.child, f.sibling, f.current, f.stateNode?.current]) if (n) queue.push(n);
      }
    }
    if (!state)
      throw Error(
        english
          ? "Wait until your character and inventory are visible on the game page, then try again."
          : "角色数据还没加载好。进入游戏主页，等人物和背包显示后再读取。"
      );
    return { host, state, character: characterOf(state) };
  }

  function isGameMap(value) {
    return typeof value?.get === "function" && typeof value?.entries === "function";
  }

  function hasGameEntries(value) {
    return isGameMap(value) ? value.size > 0 : Object.keys(value || {}).length > 0;
  }

  function gameEntry(value, key) {
    return isGameMap(value) ? (value.get(key) ?? value.get(String(key))) : value?.[key];
  }

  function gameEntries(value, numericKeys = false) {
    if (isGameMap(value)) return [...value.entries()];
    if (numericKeys && Array.isArray(value)) return value.map((v, i) => [i, v]);
    return Object.entries(value || {});
  }

  function extractLiveCommunityBuffs(state, character) {
    const num = (v) => {
      if (typeof v === "number" && Number.isFinite(v)) return v;
      if (typeof v === "string" && /^\d+(?:\.\d+)?$/.test(v.trim())) return Number(v.trim());
      return null;
    };
    const byHrid = new Map();
    const record = (rawHrid, level, expireTime = null) => {
      const tail = String(rawHrid || "")
        .split("/")
        .pop();
      const hrid = KNOWN_HRIDS[tail] || (String(rawHrid || "").startsWith("/community_buff_types/") ? rawHrid : null);
      const lv = num(level);
      if (!hrid || !(lv > 0)) return;
      const prev = byHrid.get(hrid);
      if (!prev || lv > prev.level) {
        byHrid.set(hrid, {
          hrid,
          level: Math.min(20, Math.round(lv)),
          expireTime: expireTime || prev?.expireTime || null
        });
      }
    };

    for (const key of ["communityBuffs", "activeCommunityBuffs", "communityBuffMap", "communityBuffDict"]) {
      const src = state?.[key];
      if (!src) continue;
      for (const [k, v] of gameEntries(src, true)) {
        if (!v) continue;
        if (typeof v === "number") {
          record(k, v);
        } else if (typeof v === "object") {
          const exp = v.expireTime || v.expiresAt || v.endTime || null;
          if (exp && typeof exp === "string") {
            const ts = Date.parse(exp);
            if (Number.isFinite(ts) && ts <= Date.now()) continue;
          }
          record(v.hrid || v.communityBuffTypeHrid || v.typeHrid || k, v.level ?? v.currentLevel ?? v.buffLevel, exp);
        }
      }
    }

    const actMap =
      state?.communityActionTypeBuffsDict || state?.communityActionTypeBuffsMap || state?.communityActionTypeBuffs;
    if (actMap) {
      for (const [, list] of gameEntries(actMap, true)) {
        for (const b of Array.isArray(list) ? list : []) {
          if (!b || typeof b !== "object") continue;
          const spec = UNIQUE_TO_BUFF[b.uniqueHrid];
          if (!spec) continue;
          if (b.level > 0) {
            record(spec.hrid, b.level, b.expireTime || null);
          } else {
            const boost = num(b.flatBoost) ?? num(b.ratioBoost) ?? 0;
            if (boost >= spec.base - 1e-4) {
              const derived = Math.max(1, Math.min(20, Math.round((boost - spec.base) / spec.step) + 1));
              record(spec.hrid, derived, b.expireTime || null);
            }
          }
        }
      }
    }

    let mooPass = null;
    const mpMap = state?.mooPassActionTypeBuffsDict || state?.mooPassActionTypeBuffsMap || state?.mooPassBuffsMap;
    if (mpMap != null) mooPass = gameEntries(mpMap, true).some(([, v]) => Array.isArray(v) && v.length > 0);
    if (mooPass === null && Array.isArray(state?.mooPassBuffs)) mooPass = state.mooPassBuffs.length > 0;
    if (mooPass === null) {
      for (const src of [state, state?.characterInfo, character, state?.user, state?.account]) {
        const exp = src?.mooPassExpireTime || src?.mooPassExpiresAt;
        if (typeof exp === "string" && exp) {
          const ts = Date.parse(exp);
          if (Number.isFinite(ts)) {
            mooPass = ts > Date.now();
            break;
          }
        } else if (typeof src?.hasMooPass === "boolean") {
          mooPass = src.hasMooPass;
          break;
        }
      }
    }

    const doc = pageWindow.document || (typeof document < "u" ? document : null);
    if ((byHrid.size === 0 || mooPass === null) && doc?.querySelectorAll) {
      const icons =
        doc.querySelectorAll('[class*="Header_"] svg use,[class*="Buff"] svg use,[class*="buff"] svg use') || [];
      for (const useEl of icons) {
        if (typeof useEl?.getAttribute !== "function") continue;
        const href = String(useEl.getAttribute("href") || useEl.getAttribute("xlink:href") || "");
        if (!href) continue;
        const container =
          (typeof useEl.closest === "function" &&
            useEl.closest('[class*="Buff"], [class*="buff"], [class*="Header_"]')) ||
          useEl.parentElement?.parentElement;
        if (!container) continue;
        const text = (container.textContent || "").trim();
        if (mooPass === null && /moo_pass/i.test(href)) {
          if (
            /\d+\s*[dhm秒分时天]/i.test(text) ||
            (typeof container.closest === "function" && container.closest('[class*="Header"]'))
          ) {
            mooPass = true;
          }
        }
        const lvMatch = text.match(/Lv\.?\s*(\d{1,2})/i);
        if (lvMatch) {
          for (const [key, hrid] of Object.entries(KNOWN_HRIDS)) {
            if (href.includes("#" + key) || href.endsWith("/" + key)) {
              record(hrid, Number(lvMatch[1]));
            }
          }
        }
      }
    }

    return {
      schema: "mwi-community-buffs-live-v1",
      observedAt: Date.now(),
      mooPass: mooPass === null ? false : Boolean(mooPass),
      buffs: [...byHrid.values()]
    };
  }

  function parseGameWearable(raw) {
    if (typeof raw === "string") {
      const parts = raw.split("::");
      if (parts.length < 4) return null;
      return { locationHrid: parts[1], itemHrid: parts[2], enhancementLevel: Number(parts[3]) || 0 };
    }
    if (raw?.itemHrid)
      return {
        locationHrid: raw.itemLocationHrid,
        itemHrid: raw.itemHrid,
        enhancementLevel: Number(raw.enhancementLevel) || 0
      };
    return null;
  }

  function copyGameTriggers(list) {
    if (!Array.isArray(list)) return [];
    return list
      .filter((t) => t?.dependencyHrid && t.conditionHrid && t.comparatorHrid)
      .map((t) => ({
        dependencyHrid: String(t.dependencyHrid),
        conditionHrid: String(t.conditionHrid),
        comparatorHrid: String(t.comparatorHrid),
        value: Number.isFinite(Number(t.value)) ? Number(t.value) : 0
      }));
  }

  function isGameItemHrid(value) {
    return /^\/items\/[a-z0-9_]+$/.test(value);
  }

  function readCombatSlots(abilityAt, food, drinks, abilityRules, supplyRules, preset = false) {
    const setup = {},
      triggerMap = {};
    const hasRuleMap = (map) => Boolean(map && typeof map === "object" && !Array.isArray(map));
    const saveRules = (id, map) => {
      const rules = gameEntry(map, id);
      if (preset || hasRuleMap(map) || Array.isArray(rules)) triggerMap[id] = copyGameTriggers(rules);
    };
    if (abilityAt) {
      setup.abilities = Array.from({ length: 5 }, (_, i) => {
        const ability = abilityAt(i + 1);
        const id = ability?.abilityHrid;
        if (!/^\/abilities\/[a-z0-9_]+$/.test(id)) return null;
        saveRules(id, abilityRules);
        return ability;
      });
    }
    for (const [field, rows] of [
      ["food", food],
      ["drinks", drinks]
    ]) {
      if (!rows) continue;
      const byIdx =
        Array.isArray(rows) &&
        rows.some(
          (r) => r && typeof r === "object" && Number.isInteger(r.slotIndex) && r.slotIndex >= 0 && r.slotIndex < 3
        );
      if (byIdx) {
        const slots = Array(3).fill(null),
          rest = [];
        for (const r of rows) {
          const id = typeof r === "string" ? r : r?.itemHrid;
          if (!isGameItemHrid(id)) continue;
          if (Number.isInteger(r?.slotIndex) && r.slotIndex >= 0 && r.slotIndex < 3) slots[r.slotIndex] = id;
          else rest.push(id);
        }
        for (const id of rest) {
          const i = slots.indexOf(null);
          if (i >= 0) slots[i] = id;
        }
        for (const id of slots) if (id) saveRules(id, supplyRules);
        setup[field] = slots;
      } else {
        setup[field] = Array.from({ length: 3 }, (_, i) => {
          const row = gameEntry(rows, i);
          const id = typeof row === "string" ? row : row?.itemHrid;
          if (!isGameItemHrid(id)) return null;
          saveRules(id, supplyRules);
          return id;
        });
      }
    }
    if (setup.abilities || setup.food || setup.drinks) {
      return preset || abilityRules || supplyRules || Object.keys(triggerMap).length ? { ...setup, triggerMap } : setup;
    }
  }

  function readNativeLoadoutPanel(characterId) {
    const doc = pageWindow.document || document;
    let empty;
    for (const element of doc.querySelectorAll('[class*="LoadoutsPanel"], [class*="SkillActionDetail"]')) {
      for (const first of gameFibers(element)) {
        for (let fiber = first, depth = 0; fiber && depth < 80; fiber = fiber.return, depth++) {
          const { stateNode, memoizedProps } = fiber;
          for (const source of [stateNode?.state, stateNode?.props, memoizedProps]) {
            const owner =
              source?.character?.id ?? source?.characterInfo?.characterID ?? source?.characterInfo?.characterId;
            const loadouts = source?.characterLoadoutDict ?? source?.characterLoadoutMap;
            if (Number(owner) !== Number(characterId) || source?.isLoading || source?.isFullDisconnected || !loadouts)
              continue;
            if (hasGameEntries(loadouts)) return loadouts;
            empty = loadouts;
          }
        }
      }
    }
    return empty;
  }

  function sanitizeGameTalisman(raw, fallbackId = null, overrideSlotIndex = null) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const rawType = typeof raw.talismanTypeHrid === "string" ? raw.talismanTypeHrid.trim() : "";
    const talismanTypeHrid = /^\/talisman_types\/[a-z0-9_]+$/.test(rawType) ? rawType : "/talisman_types/combat";
    const rawSlot = overrideSlotIndex != null ? overrideSlotIndex : raw.slotIndex;
    const slotNum = Number(rawSlot ?? 0);
    const slotIndex = Number.isInteger(slotNum) && slotNum >= 0 && slotNum <= 6 ? slotNum : 0;
    const modifiers = [];
    // Strictly read active modifiers only; ignore unconfirmed reroll pendingModifiers.
    for (const m of Array.isArray(raw.modifiers) ? raw.modifiers : []) {
      if (modifiers.length >= 8) break;
      const hrid = typeof m?.hrid === "string" ? m.hrid.trim() : "";
      if (!/^\/talisman_modifiers\/[a-z0-9_]+$/.test(hrid)) continue;
      const g = Number(m.grade ?? 1);
      const grade = Number.isFinite(g) ? Math.max(1, Math.min(6, Math.floor(g))) : 1;
      modifiers.push({ hrid, grade });
    }
    const idNum = Number(raw.id ?? fallbackId);
    return {
      ...(Number.isSafeInteger(idNum) && idNum > 0 ? { id: idNum } : {}),
      talismanTypeHrid,
      slotIndex,
      modifiers
    };
  }

  function extractCharacterTalismans(state) {
    const rawMap = state?.characterTalismanMap ?? state?.characterTalismanDict ?? state?.characterTalismans;
    const talismanById = new Map();
    if (rawMap == null || typeof rawMap !== "object") {
      return { talismanById, talismans: [], slottedTalismans: [], hasSource: false };
    }
    const talismans = [];
    const slottedBySlot = new Map();
    for (const [key, raw] of gameEntries(rawMap, true)) {
      const clean = sanitizeGameTalisman(raw, key);
      if (!clean) continue;
      if (clean.id) talismanById.set(clean.id, clean);
      talismans.push(clean);
      if (clean.slotIndex >= 1 && clean.slotIndex <= 6 && !slottedBySlot.has(clean.slotIndex)) {
        slottedBySlot.set(clean.slotIndex, {
          ...(clean.id ? { id: clean.id } : {}),
          talismanTypeHrid: clean.talismanTypeHrid,
          slotIndex: clean.slotIndex,
          modifiers: clean.modifiers.map((m) => ({ ...m }))
        });
      }
    }
    const slottedTalismans = [...slottedBySlot.values()].sort((a, b) => a.slotIndex - b.slotIndex);
    return { talismanById, talismans, slottedTalismans, hasSource: true };
  }

  function resolveLoadoutTalismans(talismanIdMap, talismanById, directSlotted = null) {
    if (talismanIdMap != null && typeof talismanIdMap === "object") {
      const bySlot = new Map();
      for (const [slotKey, rawTid] of gameEntries(talismanIdMap, true)) {
        const slotIndex = Number(slotKey);
        const tid = Number(rawTid);
        if (!Number.isInteger(slotIndex) || slotIndex < 1 || slotIndex > 6 || bySlot.has(slotIndex)) continue;
        if (!Number.isSafeInteger(tid) || tid <= 0) continue;
        const hit = talismanById?.get(tid);
        if (!hit) continue;
        bySlot.set(slotIndex, {
          talismanTypeHrid: hit.talismanTypeHrid,
          slotIndex,
          modifiers: hit.modifiers.map((m) => ({ ...m }))
        });
      }
      return [...bySlot.values()].sort((a, b) => a.slotIndex - b.slotIndex);
    }
    if (Array.isArray(directSlotted)) {
      const bySlot = new Map();
      for (const row of directSlotted) {
        const clean = sanitizeGameTalisman(row);
        if (!clean || clean.slotIndex < 1 || clean.slotIndex > 6 || bySlot.has(clean.slotIndex)) continue;
        bySlot.set(clean.slotIndex, {
          talismanTypeHrid: clean.talismanTypeHrid,
          slotIndex: clean.slotIndex,
          modifiers: clean.modifiers
        });
      }
      return [...bySlot.values()].sort((a, b) => a.slotIndex - b.slotIndex);
    }
    return undefined;
  }

  function extractGameLoadouts(source, items, abilities, talismanById = null, globalTriggerDict = null) {
    if (!source || typeof source !== "object") return undefined;
    const ca = "/action_types/combat";
    const lv = new Map((abilities || []).map((r) => [r.abilityHrid, r.level]));
    const best = new Map();
    for (const { itemHrid: h, itemLocationHrid: l, enhancementLevel: e, count: c } of items) {
      if (c > 0 && !String(l).includes("market")) best.set(h, Math.max(best.get(h) || 0, e || 0));
    }
    const ord = (e) => {
      const v = e?.ordinal ?? e?.sortIndex ?? e?.order ?? e?.displayOrder;
      const s = typeof v === "string" ? v.trim() : v;
      if (s == null || s === "" || typeof s === "boolean") return;
      const n = +s;
      return Number.isFinite(n) ? n : String(s);
    };
    const picked = [];
    let rec = false;
    const rr = gameEntries(source),
      doc = pageWindow.document || document,
      da = "data-loadout-id";
    const dm = rr.length > 1 && !rr.some(([, e]) => ord(e) !== undefined) && doc?.querySelectorAll ? new Map() : null;
    if (dm)
      for (const el of doc.querySelectorAll("[" + da + "]")) {
        const i = +(el.getAttribute?.(da) ?? el.dataset?.loadoutId);
        if (i > 0 && !dm.has(i)) dm.set(i, dm.size);
      }
    const rows = rr.sort(([ak, a], [bk, b]) => {
      const ai = +(a?.id ?? ak),
        bi = +(b?.id ?? bk);
      const dp = dm?.size ? (dm.get(ai) ?? 1e9) - (dm.get(bi) ?? 1e9) : 0;
      if (dp) return dp;
      const ao = ord(a) ?? 0,
        bo = ord(b) ?? 0;
      return ao !== bo ? (Number.isFinite(ao - bo) ? ao - bo : ao < bo ? -1 : 1) : ai - bi;
    });
    for (const [k, e] of rows) {
      const id = +(e?.id ?? k),
        name = typeof e?.name === "string" ? e.name.trim().slice(0, 80) : "";
      if (!Number.isSafeInteger(id) || id <= 0 || !name || !e.wearableMap || typeof e.wearableMap !== "object")
        continue;
      rec = true;
      if (e.actionTypeHrid !== ca) continue;
      const eq = {};
      let th = false;
      for (const [loc, ref] of gameEntries(e.wearableMap)) {
        const it = parseGameWearable(ref);
        if (!it || !isGameItemHrid(it.itemHrid)) continue;
        const sn = String(loc || it.locationHrid || "")
          .split("/")
          .pop();
        const sl = sn === "main_hand" || sn === "two_hand" ? "weapon" : sn;
        if (!ks.has(sl) || (sl === "weapon" && th)) continue;
        const el = e.useExactEnhancement ? it.enhancementLevel : (best.get(it.itemHrid) ?? it.enhancementLevel);
        eq[sl] = { itemHrid: it.itemHrid, enhancementLevel: Math.max(0, Math.min(20, Math.floor(el))) };
        if (sn === "two_hand") th = true;
      }
      if (th) delete eq.off_hand;
      const abAt =
        e.abilityMap &&
        ((i) => {
          const h = gameEntry(e.abilityMap, i);
          return { abilityHrid: h, level: Math.max(1, lv.get(h) || 1) };
        });
      const abRules = hasGameEntries(e.abilityCombatTriggersMap)
        ? e.abilityCombatTriggersMap
        : hasGameEntries(globalTriggerDict)
          ? globalTriggerDict
          : e.abilityCombatTriggersMap;
      const setup = readCombatSlots(
        abAt,
        e.foodItemHrids,
        e.drinkItemHrids,
        abRules,
        e.consumableCombatTriggersMap,
        true
      );
      const slottedTalismans = resolveLoadoutTalismans(e.talismanIdMap, talismanById, e.slottedTalismans);
      const o = ord(e),
        n = typeof o === "number" ? o : o !== undefined || dm?.size ? picked.length : undefined;
      const preset = {
        id,
        name,
        ...(Number.isFinite(n) ? { ordinal: n } : {}),
        actionTypeHrid: ca,
        equipment: eq,
        ...setup,
        ...(slottedTalismans !== undefined ? { slottedTalismans } : {})
      };
      if (
        Object.keys(eq).length ||
        slottedTalismans?.length ||
        [preset.abilities, preset.food, preset.drinks].some((l) => l?.some(Boolean))
      )
        picked.push(preset);
      if (picked.length === 100) break;
    }
    return rec || !rows.length ? picked : undefined;
  }

  function countGameLoadouts(source) {
    if (!source || typeof source !== "object") return undefined;
    let total = 0,
      seen = false;
    const rows = gameEntries(source);
    for (const [k, e] of rows) {
      if (!e || typeof e !== "object") continue;
      const id = +(e.id ?? k);
      if (!Number.isSafeInteger(id) || id <= 0) continue;
      if (typeof e.name !== "string" && (!e.wearableMap || typeof e.wearableMap !== "object")) continue;
      seen = true;
      total++;
    }
    return seen || !rows.length ? total : undefined;
  }

  function extractLabyrinthProfile(state, character, items, abilities, talismanById = null, combatLoadouts = null) {
    const resolvedTalismanById = talismanById ?? extractCharacterTalismans(state).talismanById;
    const num = (v) => {
      if (typeof v === "number" && Number.isFinite(v)) return v;
      if (typeof v === "string" && /^[+-]?\d+(?:\.\d+)?$/.test(v.trim())) return Number(v.trim());
      return null;
    };
    const toPascal = (tail) =>
      String(tail || "")
        .split("_")
        .filter(Boolean)
        .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
        .join("");
    const clampUpgrade = (v) => {
      const n = num(v);
      return n === null ? null : Math.max(0, Math.min(12, Math.floor(n)));
    };

    let detected = false;
    const info =
      state?.characterInfo && typeof state.characterInfo === "object"
        ? state.characterInfo
        : character && typeof character === "object"
          ? character
          : {};
    const upgrades = {
      damage: 0,
      attack_speed: 0,
      cast_speed: 0,
      critical_rate: 0,
      experience: 0,
      skilling_speed: 0,
      skilling_efficiency: 0,
      skilling_success: 0,
      skilling_double_progress: 0
    };
    for (const [key, field] of upgradeFieldMap) {
      const val = clampUpgrade(info?.[field] ?? character?.[field]);
      if (val !== null) {
        upgrades[key] = val;
        detected = true;
      }
    }

    const lab =
      state?.characterLabyrinth && typeof state.characterLabyrinth === "object" ? state.characterLabyrinth : null;
    const setting =
      state?.characterSetting && typeof state.characterSetting === "object" ? state.characterSetting : null;
    const runActive = Boolean(
      lab &&
      ((Array.isArray(lab.roomData) && lab.roomData.length > 0) ||
        (typeof lab.pathData === "string" && lab.pathData.trim().length > 2) ||
        (Array.isArray(lab.pathData) && lab.pathData.length > 0) ||
        state?.labyrinthRoomProgress ||
        (Array.isArray(state?.labyrinthBattleMonsters) && state.labyrinthBattleMonsters.length > 0))
    );
    const hasSettingCrates = Boolean(
      setting &&
      (Object.hasOwn(setting, "labyrinthCoffeeCrateHrid") || Object.hasOwn(setting, "labyrinthFoodCrateHrid"))
    );
    const hasLabCrates = Boolean(
      lab && (Object.hasOwn(lab, "coffeeCrateItemHrid") || Object.hasOwn(lab, "foodCrateItemHrid"))
    );
    const hasSettingTeaCrate = Boolean(setting && Object.hasOwn(setting, "labyrinthTeaCrateHrid"));
    const hasLabTeaCrate = Boolean(lab && Object.hasOwn(lab, "teaCrateItemHrid"));
    let coffeeCrate = "";
    let foodCrate = "";
    let teaCrate = "";
    let cratesDetected = false;
    let teaCrateDetected = false;
    if (hasSettingCrates && (!runActive || !hasLabCrates)) {
      coffeeCrate = String(setting.labyrinthCoffeeCrateHrid || "");
      foodCrate = String(setting.labyrinthFoodCrateHrid || "");
      cratesDetected = true;
      detected = true;
    } else if (hasLabCrates) {
      coffeeCrate = String(lab.coffeeCrateItemHrid || "");
      foodCrate = String(lab.foodCrateItemHrid || "");
      cratesDetected = true;
      if (coffeeCrate || foodCrate) detected = true;
    }
    if (hasSettingTeaCrate && (!runActive || !hasLabTeaCrate)) {
      teaCrate = String(setting.labyrinthTeaCrateHrid || "");
      teaCrateDetected = true;
      detected = true;
    } else if (hasLabTeaCrate) {
      teaCrate = String(lab.teaCrateItemHrid || "");
      teaCrateDetected = true;
      if (teaCrate) detected = true;
    }
    const crates = { coffee: coffeeCrate, food: foodCrate, tea: teaCrate };

    const maxEnhByItem = new Map();
    for (const it of Array.isArray(items) ? items : []) {
      if (!it?.itemHrid || !(Number(it.count) > 0) || String(it.itemLocationHrid || "").includes("market")) continue;
      const enh = Math.max(0, Math.min(20, Math.floor(Number(it.enhancementLevel || 0))));
      const prev = maxEnhByItem.get(it.itemHrid);
      if (prev === undefined || enh > prev) maxEnhByItem.set(it.itemHrid, enh);
    }
    const abilityLevelByHrid = new Map();
    for (const ab of Array.isArray(abilities) ? abilities : []) {
      if (!ab?.abilityHrid) continue;
      const lv = num(ab.level);
      if (lv !== null && lv > 0) abilityLevelByHrid.set(ab.abilityHrid, Math.floor(lv));
    }
    for (const [k, v] of gameEntries(state?.characterAbilityMap ?? state?.characterAbilityDict, true)) {
      const hrid = String(v?.abilityHrid || k || "");
      const lv = num(typeof v === "number" ? v : (v?.level ?? v?.currentLevel));
      if (hrid && lv !== null && lv > 0 && !abilityLevelByHrid.has(hrid)) {
        abilityLevelByHrid.set(hrid, Math.floor(lv));
      }
    }

    const lookupLoadout = (dict, id) => {
      if (!dict || !(id > 0)) return null;
      if (isGameMap(dict)) return gameEntry(dict, id) || null;
      if (dict[id]) return dict[id];
      if (dict[String(id)]) return dict[String(id)];
      for (const val of Object.values(dict)) {
        if (Number(val?.id) === id) return val;
      }
      return null;
    };
    const loadoutDict = state?.characterLoadoutDict ?? state?.characterLoadoutMap ?? null;
    const globalTriggerDict = state?.abilityCombatTriggersDict ?? state?.abilityCombatTriggersMap ?? null;
    const combatLoadoutIds = new Set();
    for (const lo of Array.isArray(combatLoadouts) ? combatLoadouts : []) {
      const cid = Number(lo?.id);
      if (Number.isSafeInteger(cid) && cid > 0) combatLoadoutIds.add(cid);
    }
    const loadoutIds = {};
    const loadouts = {};
    const assignedLoadoutIds = new Set();
    const skipThresholds = {};

    if (setting) {
      let curAb = null;
      for (const tail of MONSTER_TAILS) {
        const monsterHrid = "/monsters/" + tail;
        const suffix = toPascal(tail);
        const skipKey = "labyrinthSkip" + suffix;
        if (Object.hasOwn(setting, skipKey)) {
          const sk = num(setting[skipKey]);
          if (sk !== null) {
            skipThresholds[monsterHrid] = Math.floor(sk);
            detected = true;
          }
        }
        const loadoutKey = "labyrinthLoadout" + suffix;
        const loadoutId = Number(setting[loadoutKey] || 0);
        if (!(loadoutId > 0)) continue;
        const rawLoadout = loadoutDict ? lookupLoadout(loadoutDict, loadoutId) : null;
        if (rawLoadout && rawLoadout.actionTypeHrid !== "/action_types/combat" && rawLoadout.actionTypeHrid !== "") {
          continue;
        }
        const lid = Math.floor(loadoutId);
        assignedLoadoutIds.add(lid);
        detected = true;
        if (combatLoadoutIds.has(lid)) {
          loadoutIds[monsterHrid] = lid;
          continue;
        }
        if (!rawLoadout) continue;
        const equipment = {};
        let th = false;
        for (const [locKey, rawRef] of gameEntries(rawLoadout.wearableMap, true)) {
          const parsed = parseGameWearable(rawRef);
          if (!parsed || typeof parsed.itemHrid !== "string" || !parsed.itemHrid) continue;
          if (parsed.itemHrid.includes("task_badge")) continue;
          const rawSlot = String(locKey || parsed.locationHrid || "")
            .replace(/^\/item_locations\//, "")
            .replace(/^\/equipment_types\//, "");
          const slot = rawSlot === "main_hand" || rawSlot === "two_hand" ? "weapon" : rawSlot;
          if (!ALLOWED_SLOTS.has(slot) || (slot === "weapon" && th)) continue;
          const enh = rawLoadout.useExactEnhancement
            ? parsed.enhancementLevel
            : (maxEnhByItem.get(parsed.itemHrid) ?? parsed.enhancementLevel);
          equipment[slot] = { itemHrid: parsed.itemHrid, enhancementLevel: Math.max(0, Math.min(20, Math.floor(enh))) };
          if (rawSlot === "two_hand") th = true;
        }
        if (th) delete equipment.off_hand;
        const rawAbMap = rawLoadout.abilityMap || {};
        const useCurrentAbilities = rawLoadout.actionTypeHrid === "" && gameEntries(rawAbMap, true).length === 0;
        if (useCurrentAbilities && !curAb) {
          curAb = {};
          const rawCur = state?.characterAbilityMap ?? state?.characterAbilityDict ?? state?.characterAbilities;
          for (const [, v] of gameEntries(rawCur, true)) {
            const sn = Number(v?.slotNumber || 0);
            if (sn >= 1 && sn <= 5 && v?.abilityHrid) curAb[sn] = String(v.abilityHrid);
          }
        }
        const abMap = useCurrentAbilities ? curAb : rawAbMap;
        const abList = [];
        for (let slot = 1; slot <= 5; slot += 1) {
          const abHrid = String(gameEntry(abMap, slot) || "");
          if (!abHrid) {
            abList.push({ abilityHrid: "", level: 1 });
          } else {
            abList.push({ abilityHrid: abHrid, level: abilityLevelByHrid.get(abHrid) || 1 });
          }
        }
        const rawTrigMap = useCurrentAbilities ? null : rawLoadout.abilityCombatTriggersMap;
        const rawTrigEntries = gameEntries(rawTrigMap, true);
        const triggerMap = {};
        if (rawTrigEntries.length > 0) {
          for (const ab of abList) {
            if (!ab.abilityHrid) continue;
            const val = gameEntry(rawTrigMap, ab.abilityHrid);
            triggerMap[ab.abilityHrid] = Array.isArray(val) ? copyGameTriggers(val) : [];
          }
        } else if (globalTriggerDict) {
          for (const ab of abList) {
            if (!ab.abilityHrid) continue;
            const gVal = gameEntry(globalTriggerDict, ab.abilityHrid);
            if (Array.isArray(gVal)) {
              triggerMap[ab.abilityHrid] = copyGameTriggers(gVal);
            }
          }
        }
        const slottedTalismans = resolveLoadoutTalismans(
          rawLoadout.talismanIdMap,
          resolvedTalismanById,
          rawLoadout.slottedTalismans
        );
        loadouts[monsterHrid] = {
          loadoutId: lid,
          name: String(rawLoadout.name || ""),
          equipment,
          abilities: abList,
          triggerMap,
          ...(slottedTalismans !== undefined ? { slottedTalismans } : {})
        };
      }
    }

    const skillingLoadouts = {};
    if (setting) {
      for (const sk of LIFE_SKILL_TAILS) {
        const suffix = toPascal(sk);
        const loadoutKey = "labyrinthLoadout" + suffix;
        const loadoutId = Number(setting[loadoutKey] || 0);
        if (!(loadoutId > 0)) continue;
        const rawLoadout = loadoutDict ? lookupLoadout(loadoutDict, loadoutId) : null;
        if (!rawLoadout) continue;
        const toolSlot = sk + "_tool";
        const equipment = {};
        for (const [locKey, rawRef] of gameEntries(rawLoadout.wearableMap, true)) {
          const parsed = parseGameWearable(rawRef);
          if (!parsed || typeof parsed.itemHrid !== "string" || !parsed.itemHrid) continue;
          const rawSlot = String(locKey || parsed.locationHrid || "")
            .replace(/^\/item_locations\//, "")
            .replace(/^\/equipment_types\//, "");
          if (rawSlot !== toolSlot && !ALLOWED_SLOTS.has(rawSlot)) continue;
          const enh = rawLoadout.useExactEnhancement
            ? parsed.enhancementLevel
            : (maxEnhByItem.get(parsed.itemHrid) ?? parsed.enhancementLevel);
          equipment[rawSlot] = {
            itemHrid: parsed.itemHrid,
            enhancementLevel: Math.max(0, Math.min(20, Math.floor(enh)))
          };
        }
        const slottedTalismans = resolveLoadoutTalismans(
          rawLoadout.talismanIdMap,
          resolvedTalismanById,
          rawLoadout.slottedTalismans
        );
        skillingLoadouts[sk] = {
          loadoutId: Math.floor(loadoutId),
          name: String(rawLoadout.name || ""),
          equipment,
          ...(slottedTalismans !== undefined ? { slottedTalismans } : {})
        };
        detected = true;
      }
    }

    if (!detected) return null;
    return {
      source: "game-live",
      upgrades,
      crates,
      ...(cratesDetected ? { cratesDetected: true } : {}),
      ...(teaCrateDetected ? { teaCrateDetected: true } : {}),
      ...(Object.keys(loadoutIds).length > 0 ? { loadoutIds } : {}),
      ...(Object.keys(loadouts).length > 0 ? { loadouts } : {}),
      ...(Object.keys(skillingLoadouts).length > 0 ? { skillingLoadouts } : {}),
      ...(assignedLoadoutIds.size > 0 ? { assignedLoadoutCount: Math.min(10, assignedLoadoutIds.size) } : {}),
      skipThresholds
    };
  }

  function extractCharacterAchievements(state, character) {
    const achievements = {};
    const achievementTiers = {};
    let foundAnySource = false;

    const sources = [
      state?.characterAchievementMap,
      state?.characterAchievementDict,
      state?.characterAchievements,
      state?.completedAchievements,
      state?.achievementMap,
      character?.achievements
    ];
    const isDone = (o) =>
      o?.isCompleted === true || o?.completed === true || Boolean(o?.completedTime || o?.completedAt);
    for (const src of sources) {
      if (!src) continue;
      foundAnySource = true;
      if (Array.isArray(src)) {
        for (const item of src) {
          if (typeof item === "string" && item.startsWith("/achievements/")) {
            achievements[item] = true;
          } else if (item && typeof item === "object") {
            const hrid = String(item.achievementHrid || item.hrid || "");
            if (hrid.startsWith("/achievements/") && isDone(item)) achievements[hrid] = true;
          }
        }
      } else {
        for (const [k, v] of gameEntries(src, true)) {
          if (v === true || v === 1) {
            if (String(k).startsWith("/achievements/")) achievements[String(k)] = true;
          } else if (v && typeof v === "object") {
            const hrid = String(v.achievementHrid || v.hrid || k || "");
            if (hrid.startsWith("/achievements/") && isDone(v)) achievements[hrid] = true;
          }
        }
      }
    }

    for (const mapKey of ["achievementActionTypeBuffsMap", "achievementBuffsMap"]) {
      const buffMap = state?.[mapKey];
      if (!buffMap) continue;
      foundAnySource = true;
      for (const [, list] of gameEntries(buffMap, true)) {
        for (const b of Array.isArray(list) ? list : []) {
          const u = String(b?.uniqueHrid || "");
          const m = achRe.exec(u);
          if (m) achievementTiers[m[1]] = true;
        }
      }
    }

    for (const tierKey of ["characterAchievementTierMap", "achievementTierMap", "achievementTiers"]) {
      const tMap = state?.[tierKey];
      if (!tMap) continue;
      foundAnySource = true;
      for (const [k, v] of gameEntries(tMap, true)) {
        const tail = String(v?.achievementTierHrid || v?.tierHrid || k || "")
          .replace(/^\/achievement_tiers\//, "")
          .toLowerCase();
        if (!achTierSet.has(tail)) continue;
        if (v === true || v === 1 || v?.isCompleted === true || v?.completed === true || v?.enabled === true) {
          achievementTiers[tail] = true;
        }
      }
    }

    if (!foundAnySource) return null;
    const fullTiers = {};
    for (const t of TIER_KEYS) fullTiers[t] = Boolean(achievementTiers[t]);
    return {
      achievements,
      achievementTiers: fullTiers
    };
  }

  function mwiSha256Hex(input) {
    const str = String(input ?? "");
    let bytes;
    if (typeof TextEncoder < "u") {
      bytes = (mEnc || (mEnc = new TextEncoder())).encode(str);
    } else {
      const utf8 = unescape(encodeURIComponent(str));
      bytes = new Uint8Array(utf8.length);
      for (let i = 0; i < utf8.length; i++) bytes[i] = utf8.charCodeAt(i);
    }
    const K = shaK;
    let h0 = 0x6a09e667,
      h1 = 0xbb67ae85,
      h2 = 0x3c6ef372,
      h3 = 0xa54ff53a;
    let h4 = 0x510e527f,
      h5 = 0x9b05688c,
      h6 = 0x1f83d9ab,
      h7 = 0x5be0cd19;
    const bitLen = bytes.length * 8;
    const paddedLen = ((bytes.length + 9 + 63) >> 6) << 6;
    const buf = new Uint8Array(paddedLen);
    buf.set(bytes);
    buf[bytes.length] = 0x80;
    const view = new DataView(buf.buffer);
    view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
    view.setUint32(paddedLen - 4, bitLen >>> 0, false);
    const W = new Uint32Array(64);
    for (let off = 0; off < paddedLen; off += 64) {
      for (let i = 0; i < 16; i++) W[i] = view.getUint32(off + i * 4, false);
      for (let i = 16; i < 64; i++) {
        const s0 =
          ((W[i - 15] >>> 7) | (W[i - 15] << 25)) ^ ((W[i - 15] >>> 18) | (W[i - 15] << 14)) ^ (W[i - 15] >>> 3);
        const s1 = ((W[i - 2] >>> 17) | (W[i - 2] << 15)) ^ ((W[i - 2] >>> 19) | (W[i - 2] << 13)) ^ (W[i - 2] >>> 10);
        W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
      }
      let a = h0,
        b = h1,
        c = h2,
        d = h3,
        e = h4,
        f = h5,
        g = h6,
        h = h7;
      for (let i = 0; i < 64; i++) {
        const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        const ch = (e & f) ^ (~e & g);
        const t1 = (h + S1 + ch + K[i] + W[i]) >>> 0;
        const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const t2 = (S0 + maj) >>> 0;
        h = g;
        g = f;
        f = e;
        e = (d + t1) >>> 0;
        d = c;
        c = b;
        b = a;
        a = (t1 + t2) >>> 0;
      }
      h0 = (h0 + a) >>> 0;
      h1 = (h1 + b) >>> 0;
      h2 = (h2 + c) >>> 0;
      h3 = (h3 + d) >>> 0;
      h4 = (h4 + e) >>> 0;
      h5 = (h5 + f) >>> 0;
      h6 = (h6 + g) >>> 0;
      h7 = (h7 + h) >>> 0;
    }
    return [h0, h1, h2, h3, h4, h5, h6, h7].map((n) => n.toString(16).padStart(8, "0")).join("");
  }

  function computeOwnerProof(host, state, character, account = false) {
    const charId = Number(character?.id);
    const rawUid =
      character?.userID ?? character?.userId ?? state?.user?.id ?? state?.userInfo?.userID ?? state?.userInfo?.userId;
    const userId = Number(rawUid);
    const userCreatedAt = typeof state?.user?.createdAt === "string" ? state.user.createdAt.trim() : "";
    if (
      !Number.isSafeInteger(charId) ||
      charId <= 0 ||
      !Number.isSafeInteger(userId) ||
      userId <= 0 ||
      !userCreatedAt
    ) {
      return null;
    }
    const env = host.startsWith("test.") ? "test" : "live";
    const scope = account ? "account-proof-v1|" + env : "owner-proof-v1|" + env + "|" + charId;
    const ck = scope + "|" + userId + "|" + userCreatedAt,
      hit = mPrf.get(ck);
    if (hit) return hit;
    const p = "v1:" + mwiSha256Hex("mwi-" + ck);
    if (mPrf.size >= 32) mPrf.delete(mPrf.keys().next().value);
    mPrf.set(ck, p);
    return p;
  }

  function capturePlannerCharacter(lang, game = findMwiGameState(lang)) {
    const { host, state, character } = game;
    const number = (value) =>
      typeof value === "number"
        ? value
        : typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value)
          ? Number(value)
          : null;
    function levels(source, key) {
      return source == null
        ? null
        : gameEntries(source).map(([id, v]) => ({
            [key]: v?.[key] || v?.hrid || id,
            level: number(typeof v === "number" ? v : (v?.level ?? v?.currentLevel))
          }));
    }
    let buffs;
    for (const source of [state, character, state.guild]) {
      for (const k of "characterGuildBuffMap,characterGuildBuffDict,characterGuildBuffs,characterGuildBuffLevelMap,characterGuildBuffLevelDict,guildBuffLevelMap,guildBuffLevelDict,guildBuffLevels,guildBuffMap,guildBuffDict".split(
        ","
      ))
        if (source?.[k] != null) {
          buffs = source[k];
          break;
        }
      if (buffs != null) break;
    }
    const items = gameEntries(state.characterItemMap).map(([key, i]) => ({
      stackKey: String(key),
      id: i.id,
      itemHrid: i.itemHrid,
      itemLocationHrid: i.itemLocationHrid,
      count: number(i.count),
      enhancementLevel: number(i.enhancementLevel ?? 0)
    }));
    const rawAbilities = state.characterAbilityMap ?? state.characterAbilityDict ?? state.characterAbilities;
    const abilityRows =
      rawAbilities == null
        ? null
        : gameEntries(rawAbilities).map(([id, v]) => {
            const row = {
              abilityHrid: v?.abilityHrid || v?.hrid || id,
              level: number(typeof v === "number" ? v : (v?.level ?? v?.currentLevel)),
              slotNumber: number(v?.slotNumber)
            };
            const xp = typeof v === "object" && v !== null ? number(v.experience ?? v.xp ?? v.totalExperience) : null;
            if (xp !== null && Number.isFinite(xp) && xp >= 0) {
              row.experience = xp;
            }
            return row;
          });
    const abilities = abilityRows?.map(({ slotNumber: _slotNumber, ...row }) => row) ?? null;
    const equippedAbilities = new Map(
      abilityRows
        ?.filter((row) => row.level > 0)
        .map(({ slotNumber, abilityHrid, level }) => [slotNumber, { abilityHrid, level }])
    );
    const combatAction = "/action_types/combat";
    const pickMap = (a, b) => (hasGameEntries(a) ? a : (b ?? a));
    const foodSlots = pickMap(state.actionTypeFoodSlotsDict, state.actionTypeFoodSlotsMap);
    const drinkSlots = pickMap(state.actionTypeDrinkSlotsDict, state.actionTypeDrinkSlotsMap);
    const globalTriggerDict = pickMap(state.abilityCombatTriggersDict, state.abilityCombatTriggersMap);
    const currentCombat = readCombatSlots(
      abilityRows && ((slot) => equippedAbilities.get(slot)),
      foodSlots && (gameEntry(foodSlots, combatAction) ?? []),
      drinkSlots && (gameEntry(drinkSlots, combatAction) ?? []),
      globalTriggerDict,
      pickMap(state.consumableCombatTriggersDict, state.consumableCombatTriggersMap)
    );
    const { talismanById, talismans, slottedTalismans, hasSource: hasTalismans } = extractCharacterTalismans(state);
    const native = state.characterLoadoutDict ?? state.characterLoadoutMap;
    const source = hasGameEntries(native) ? native : (readNativeLoadoutPanel(character.id) ?? native);
    const loadouts = extractGameLoadouts(source, items, abilities, talismanById, globalTriggerDict);
    const totalLoadoutCount = countGameLoadouts(source);
    const labyrinth = extractLabyrinthProfile(state, character, items, abilities, talismanById, loadouts);
    const ach = extractCharacterAchievements(state, character);
    const ownerProof = computeOwnerProof(host, state, character);
    const rawGameMode =
      character?.gameMode ?? character?.gameModeHrid ?? state?.gameMode ?? state?.characterInfo?.gameMode ?? null;
    const cleanedGameMode =
      typeof rawGameMode === "string"
        ? rawGameMode
            .trim()
            .toLowerCase()
            .replace(/^\/game_modes\//, "")
        : "";
    const gameMode =
      cleanedGameMode === "standard" || cleanedGameMode === "ironcow" || cleanedGameMode === "legacy_ironcow"
        ? cleanedGameMode
        : null;
    const gb = state.guildBuildingLevelDict ?? state.guildBuildingLevelMap,
      hasGb = hasGameEntries(gb);
    return {
      schema: "mwi-planner-character-v1",
      server: "api." + host,
      characterId: character.id,
      name: plannerCharacterName(character),
      observedAt: Date.now(),
      ...(gameMode ? { gameMode } : {}),
      ...(ownerProof ? { ownerProof } : {}),
      skills: gameEntries(state.characterSkillMap || state.characterSkills).map(([key, s]) => ({
        id: s.skillHrid || s.hrid || key,
        level: number(s.level),
        xp: number(s.experience)
      })),
      items,
      ...(hasTalismans ? { slottedTalismans, talismans } : {}),
      ...(loadouts ? { loadouts } : {}),
      ...(totalLoadoutCount !== undefined ? { totalLoadoutCount } : {}),
      ...(currentCombat ? { currentCombat } : {}),
      abilities,
      rooms: levels(state.characterHouseRoomDict ?? state.characterHouseRoomMap, "houseRoomHrid"),
      shrines: [null, 0].includes(character.guildId)
        ? []
        : (levels(buffs ?? null, "guildBuffHrid")?.map((r) => {
            const m = hasGb && shRe.exec(r.guildBuffHrid || "");
            if (!m) return r;
            const rc = gameEntry(gb, "/guild_shrines/" + m[1]);
            const cap = number(typeof rc === "object" && rc !== null ? (rc.level ?? rc.currentLevel) : rc);
            return { ...r, level: Math.min(r.level || 0, Math.max(0, Math.floor(cap ?? 0))) };
          }) ?? null),
      ...(ach ? { achievements: ach.achievements, achievementTiers: ach.achievementTiers } : {}),
      communityBuffs: extractLiveCommunityBuffs(state, character),
      ...(labyrinth ? { labyrinth } : {})
    };
  }

  function isCombatStockItem(item, id = item?.hrid) {
    return Boolean(
      item?.consumableDetail?.usableInActionTypeMap?.["/action_types/combat"] ||
      (item?.categoryHrid === "/item_categories/scroll" &&
        /^\/items\/seal_of_(?:combat_drop|attack_speed|cast_speed|damage|critical_rate|wisdom|rare_find)$/.test(id))
    );
  }

  function capturePlannerCharacterMinimized(lang, itemKinds, forSync, game = findMwiGameState(lang)) {
    const { items, ...full } = capturePlannerCharacter(lang, game);
    const itemDetailMap =
      game.state.initClientData?.itemDetailMap ||
      game.state.clientData?.itemDetailMap ||
      game.state.itemDetailMap ||
      pageWindow.mwiHelper?.initClientData?.itemDetailMap ||
      pageWindow.mwi?.initClientData?.itemDetailMap ||
      game.state.itemDetailDict;
    const hasItemCatalog = Boolean(itemDetailMap || game.state.itemDetailDict || itemKinds);
    const consumableStock = Object.create(null);
    const dedup = new Map();
    let strippedCount = 0;
    for (const { itemHrid, itemLocationHrid, count, enhancementLevel } of items) {
      if (!itemHrid || !Number.isSafeInteger(count) || count <= 0 || String(itemLocationHrid).includes("market")) {
        strippedCount++;
        continue;
      }
      const meta = gameEntry(itemDetailMap, itemHrid) ?? gameEntry(game.state.itemDetailDict, itemHrid);
      const kind = itemKinds?.[itemHrid];
      if (meta ? isCombatStockItem(meta, itemHrid) : kind === "consumable") {
        const total = (consumableStock[itemHrid] || 0) + count;
        if (Number.isSafeInteger(total)) consumableStock[itemHrid] = total;
        continue;
      }
      const worn = /^\/item_locations\/(?!inventory$|market$)[a-z_]+$/.test(itemLocationHrid || "");
      if (
        !(meta
          ? meta.equipmentDetail || meta.categoryHrid === "/item_categories/equipment"
          : kind === "equipment" || (!hasItemCatalog && (worn || Number(enhancementLevel) > 0)))
      ) {
        strippedCount++;
        continue;
      }
      const enh = Math.max(0, Math.floor(Number(enhancementLevel || 0)));
      const key = itemHrid + "@" + enh;
      const prev = dedup.get(key);
      const loc = /^\/item_locations\/[a-z_]+$/.test(itemLocationHrid) ? itemLocationHrid : "/item_locations/inventory";
      if (prev) {
        prev.count += count;
        if (loc !== "/item_locations/inventory") prev.itemLocationHrid = loc;
      } else {
        dedup.set(key, { stackKey: "eq:" + key, itemHrid, itemLocationHrid: loc, count, enhancementLevel: enh });
      }
    }
    const accountProof = forSync && computeOwnerProof(game.host, game.state, game.character, true);
    return {
      ...full,
      ...(accountProof ? { accountProof } : {}),
      privacyMinimized: true,
      items: [...dedup.values()],
      ...(itemDetailMap || itemKinds ? { consumableStock } : {}),
      _localStrippedCount: strippedCount
    };
  }

  // The game mounts this dialog for profile_shared and loadout_shared responses.
  // Read the mounted props so closing the dialog or a different reply cannot change its owner.
  function captureViewedPlannerTeammate(game = findMwiGameState()) {
    const doc = pageWindow.document || document;
    const modal = doc.querySelector?.('[class*="SharableProfile_modalContainer"]');
    for (const fiber of gameFibers(modal)) {
      for (let f = fiber; f; f = f.return) {
        const props = f.stateNode?.props ?? f.memoizedProps;
        const raw = props?.profile || props?.loadout;
        if (!raw?.sharableCharacter) continue;
        const visible = game.state.sharableProfile || game.state.sharableLoadout;
        if (visible && visible !== raw) continue;
        return plannerViewedFragment(game, raw, Boolean(props.loadout), Date.now(), linkReaderOptions());
      }
    }
    return null;
  }

  // GamePage sets partyInfo from the current session's initialization and party_updated messages.
  function plannerPartyInfo(game) {
    if ("partyInfo" in game.state) return game.state.partyInfo;
    const doc = pageWindow.document || document;
    const panel = doc.querySelector?.('[class^="Party_party__"], [class*=" Party_party__"]');
    for (const root of gameFibers(panel)) {
      for (let f = root; f; f = f.return) {
        const props = f.stateNode?.props || f.memoizedProps;
        if (props?.partyInfo?.partySlotMap && Number(props.character?.id) === Number(game.character.id))
          return props.partyInfo;
      }
    }
  }

  function plannerCurrentParty(game, info = plannerPartyInfo(game)) {
    const id = Number(info?.party?.id);
    const ownerId = Number(game.character.id);
    const slotEntries = gameEntries(info?.partySlotMap);
    const slots = slotEntries.map(([, slot]) => slot);
    const ownerSlot = slots.find((slot) => Number(slot?.characterID ?? slot?.characterId) === ownerId);
    if (!Number.isSafeInteger(id) || id <= 0 || !ownerSlot) {
      return { id: 0, members: [] };
    }
    const ownerLoadoutId = Number(ownerSlot.characterLoadoutID ?? ownerSlot.characterLoadoutId) || 0;
    const members = new Map();
    for (const [slotKey, slot] of slotEntries) {
      const characterId = Number(slot?.characterID ?? slot?.characterId);
      if (!Number.isSafeInteger(characterId) || characterId <= 0 || characterId === ownerId) continue;
      const peer = gameEntry(info.sharableCharacterMap, characterId);
      const name = plannerCharacterName(peer) || plannerCharacterName(slot);
      members.set(characterId, {
        characterId,
        name,
        slotId: Number(slot.id ?? slot.slotId ?? slot.slotID ?? slotKey) || 0,
        loadoutId: Number(slot.characterLoadoutID ?? slot.characterLoadoutId) || 0
      });
    }
    const rawAction = [
      info?.party?.actionHrid,
      info?.party?.actionHRID,
      info?.party?.combatActionHrid,
      info?.actionHrid
    ].find((v) => typeof v === "string" && /^\/actions\/combat\/[a-z0-9_]+$/.test(v));
    const actionHrid = rawAction || undefined;
    const rawTierCandidate = info?.party?.difficultyTier ?? info?.party?.tier ?? info?.difficultyTier;
    const rawTier = rawTierCandidate == null || rawTierCandidate === "" ? NaN : Number(rawTierCandidate);
    const difficultyTier = Number.isInteger(rawTier) && rawTier >= 0 && rawTier <= 5 ? rawTier : undefined;
    return {
      id,
      members: [...members.values()].slice(0, 4),
      ...(actionHrid && { actionHrid }),
      ...(difficultyTier != null && { difficultyTier }),
      ...(ownerLoadoutId > 0 && { ownerLoadoutId })
    };
  }

  // The popups for party and guild-trial loadouts use the same reply slot.
  // Normalize already viewed game records using the same identity and field checks as the mounted dialog.
  function plannerViewedFragment(
    game,
    raw,
    isLoadout = false,
    observedAt = Date.now(),
    { itemKinds, supplyFields } = {}
  ) {
    if (!raw?.sharableCharacter) return null;
    const char = raw.sharableCharacter;
    const skillRows = gameEntries(raw.characterSkills).map(([, row]) => row);
    const wearables = gameEntries(raw.wearableItemMap).map(([, row]) => row);
    const ids = new Set(
      [
        char.id,
        char.characterID,
        char.characterId,
        raw.characterId,
        ...[...skillRows, ...wearables].map((row) => row?.characterID ?? row?.characterId)
      ]
        .filter((id) => id != null && Number(id) > 0)
        .map(Number)
    );
    if (ids.size !== 1) return null;
    const [characterId] = ids;
    const name =
      plannerCharacterName(char) ||
      plannerCurrentParty(game).members.find((row) => row.characterId === characterId)?.name;
    if (!Number.isSafeInteger(characterId) || characterId <= 0 || characterId === Number(game.character.id) || !name)
      return null;
    const env = game.host.startsWith("test.") ? "test" : "live";
    const meta = { ownerKey: env + ":" + game.character.id, characterId, name, observedAt };
    const detailMap =
      game.state.itemDetailDict ??
      game.state.itemDetailMap ??
      game.state.initClientData?.itemDetailMap ??
      pageWindow.mwiHelper?.initClientData?.itemDetailMap ??
      pageWindow.mwi?.initClientData?.itemDetailMap;
    const isEquipItem = (id) => {
      const detail = gameEntry(detailMap, id);
      if (detail) return Boolean(detail.equipmentDetail || detail.categoryHrid === "/item_categories/equipment");
      return !itemKinds || itemKinds[id] === "equipment";
    };
    const items = wearables.filter(
      (i) =>
        isGameItemHrid(i?.itemHrid) &&
        isEquipItem(i.itemHrid) &&
        (!isLoadout || !gameEntry(raw.missingItemLocationHridMap, i.itemLocationHrid))
    );
    const worn = Object.fromEntries(items.map((i) => [i.itemLocationHrid, i]));
    const equipment =
      extractGameLoadouts(
        {
          1: {
            name: "1",
            ordinal: 0,
            actionTypeHrid: "/action_types/combat",
            wearableMap: worn,
            useExactEnhancement: true
          }
        },
        [],
        []
      )?.[0]?.equipment || {};
    const bySlot = new Map(
      (Array.isArray(raw.equippedAbilities) ? raw.equippedAbilities : [])
        .filter((a) => Number.isInteger(a?.level) && a.level > 0)
        .map((a) => [Number(a.slotNumber), { abilityHrid: a.abilityHrid, level: a.level }])
    );
    const combatAction = "/action_types/combat";
    const supplyCategory = (id) => {
      if (!isGameItemHrid(id)) return null;
      const detail = gameEntry(detailMap, id);
      if (detail) {
        if (!gameEntry(detail.consumableDetail?.usableInActionTypeMap, combatAction)) return null;
        const field = supplyFields?.[id] || detail.categoryHrid?.split("/").pop();
        return field === "food" ? "food" : field === "drinks" || field === "drink" ? "drinks" : null;
      }
      if (itemKinds && itemKinds[id] !== "consumable") return null;
      const field = supplyFields?.[id];
      return field === "food" ? "food" : field === "drinks" || field === "drink" ? "drinks" : null;
    };
    const cleanViewedTalismans = (rows) => {
      if (!Array.isArray(rows)) return undefined;
      const bySlotIdx = new Map();
      for (const row of rows.slice(0, 12)) {
        if (!row || typeof row !== "object" || Array.isArray(row)) continue;
        const slotIndex = Number(row.slotIndex);
        if (!Number.isInteger(slotIndex) || slotIndex < 1 || slotIndex > 6 || bySlotIdx.has(slotIndex)) continue;
        const rawType = typeof row.talismanTypeHrid === "string" ? row.talismanTypeHrid.trim() : "";
        const talismanTypeHrid = /^\/talisman_types\/[a-z0-9_]+$/.test(rawType) ? rawType : "/talisman_types/combat";
        const modifiers = [];
        for (const m of Array.isArray(row.modifiers) ? row.modifiers : []) {
          if (modifiers.length >= 8) break;
          const hrid = typeof m?.hrid === "string" ? m.hrid.trim() : "";
          if (!/^\/talisman_modifiers\/[a-z0-9_]+$/.test(hrid)) continue;
          const g = Number(m.grade ?? 1);
          modifiers.push({ hrid, grade: Number.isFinite(g) ? Math.max(1, Math.min(6, Math.floor(g))) : 1 });
        }
        bySlotIdx.set(slotIndex, { talismanTypeHrid, slotIndex, modifiers });
      }
      return [...bySlotIdx.values()].sort((a, b) => a.slotIndex - b.slotIndex);
    };
    const slottedTalismans = cleanViewedTalismans(raw.slottedTalismans);
    const readTypedSlots = (rows, expected) => {
      const hasSlotIndex =
        Array.isArray(rows) &&
        rows.some(
          (r) => r && typeof r === "object" && Number.isInteger(r.slotIndex) && r.slotIndex >= 0 && r.slotIndex < 3
        );
      if (hasSlotIndex) {
        const slots = Array(3).fill(null);
        const pending = [];
        for (const row of rows) {
          const id = typeof row === "string" ? row : row?.itemHrid;
          if (supplyCategory(id) !== expected) continue;
          const idx = row && typeof row === "object" ? row.slotIndex : undefined;
          if (Number.isInteger(idx) && idx >= 0 && idx < 3) slots[idx] = id;
          else pending.push(id);
        }
        for (const id of pending) {
          const idx = slots.indexOf(null);
          if (idx >= 0) slots[idx] = id;
        }
        return slots;
      }
      return Array.from({ length: 3 }, (_, i) => {
        const row = gameEntry(rows, i);
        const id = typeof row === "string" ? row : row?.itemHrid;
        return supplyCategory(id) === expected ? id : null;
      });
    };
    const actionSlot = (map, dict) => {
      const src = hasGameEntries(map) ? map : (dict ?? map);
      return src && typeof src === "object" ? gameEntry(src, combatAction) : null;
    };
    const pickSupplySlots = (candidates, expected) => {
      let firstPresent = null;
      for (const candidate of candidates) {
        if (!candidate || typeof candidate !== "object") continue;
        if (
          !Array.isArray(candidate) &&
          !isGameMap(candidate) &&
          !Object.keys(candidate).some((k) => /^[0-2]$/.test(k))
        )
          continue;
        const parsed = readTypedSlots(candidate, expected);
        if (parsed.some(Boolean)) return parsed;
        if (!firstPresent) firstPresent = parsed;
      }
      return firstPresent;
    };
    let food = pickSupplySlots(
      [
        raw.foodItemHrids,
        raw.combatConsumables?.foodItemHrids,
        raw.foodHrids,
        actionSlot(raw.actionTypeFoodSlotsMap, raw.actionTypeFoodSlotsDict),
        Array.isArray(raw.food) ? raw.food : raw.food?.[combatAction]
      ],
      "food"
    );
    let drinks = pickSupplySlots(
      [
        raw.drinkItemHrids,
        raw.combatConsumables?.drinkItemHrids,
        raw.drinkHrids,
        actionSlot(raw.actionTypeDrinkSlotsMap, raw.actionTypeDrinkSlotsDict),
        Array.isArray(raw.drinks) ? raw.drinks : raw.drinks?.[combatAction]
      ],
      "drinks"
    );
    if (Array.isArray(raw.combatConsumables)) {
      const mixed = mixedCombatSlots(raw.combatConsumables, supplyCategory);
      if (!food || (!food.some(Boolean) && mixed.food.some(Boolean))) food = mixed.food;
      if (!drinks || (!drinks.some(Boolean) && mixed.drinks.some(Boolean))) drinks = mixed.drinks;
    }
    const actionType = raw.actionTypeHrid == null ? "" : raw.actionTypeHrid;
    const generalLoadout = isLoadout && actionType !== combatAction;
    if (generalLoadout) {
      if (food && !food.some(Boolean)) food = null;
      if (drinks && !drinks.some(Boolean)) drinks = null;
    }
    const combatRules = !generalLoadout;
    const isCombatLoadout = isLoadout && actionType === combatAction;
    const hasNullMap = (keys) =>
      combatRules && keys.some((k) => Object.prototype.hasOwnProperty.call(raw, k) && raw[k] === null);
    const abilityRules =
      (combatRules &&
        (raw.abilityCombatTriggersMap ??
          raw.abilityCombatTriggersDict ??
          raw.combatAbilities?.abilityCombatTriggersMap ??
          raw.triggerMap)) ||
      (hasNullMap(["abilityCombatTriggersMap", "abilityCombatTriggersDict"]) ? {} : false);
    const supplyRules =
      (combatRules &&
        (raw.consumableCombatTriggersMap ??
          raw.consumableCombatTriggersDict ??
          raw.combatConsumables?.consumableCombatTriggersMap ??
          raw.triggerMap)) ||
      (hasNullMap(["consumableCombatTriggersMap", "consumableCombatTriggersDict"]) ? {} : false);
    const readAbilities = Array.isArray(raw.equippedAbilities) && (!generalLoadout || bySlot.size > 0);
    const setup = readCombatSlots(
      readAbilities && ((i) => bySlot.get(i)),
      food,
      drinks,
      abilityRules,
      supplyRules,
      isCombatLoadout
    );
    if (isLoadout) {
      if (!raw.hasLoadout || !["/action_types/combat", ""].includes(actionType)) return null;
      const config = {
        ...(raw.wearableItemMap && { equipment }),
        ...setup,
        ...(slottedTalismans !== undefined ? { slottedTalismans } : {})
      };
      if (!Object.keys(config).length) return null;
      const digest = mwiSha256Hex(JSON.stringify(config)).slice(0, 12);
      const id = String(raw.characterLoadoutId || raw.characterLoadoutID || raw.id || raw.name || digest);
      return {
        ...meta,
        preset: { ...config, id, characterName: name, name: String(raw.name || raw.loadoutName || "").slice(0, 80) }
      };
    }
    const levels = {};
    for (const row of skillRows) {
      const skill = String(row?.skillHrid || "")
        .split("/")
        .pop();
      if (
        ["stamina", "intelligence", "attack", "melee", "defense", "ranged", "magic"].includes(skill) &&
        Number.isInteger(row?.level) &&
        row.level > 0
      )
        levels[skill] = row.level;
    }
    const mapLevels = (map, prefix) =>
      Object.fromEntries(
        gameEntries(map)
          .filter(([key]) => String(key).startsWith(prefix))
          .map(([key, row]) => [key, Number(row?.level ?? row) || 0])
      );
    const player = { ...setup, name };
    if (raw.wearableItemMap) player.equipment = equipment;
    if (slottedTalismans !== undefined) player.slottedTalismans = slottedTalismans;
    if (raw.characterSkills) player.levels = levels;
    if (raw.characterHouseRoomMap) player.houseRooms = mapLevels(raw.characterHouseRoomMap, "/house_rooms/");
    if (raw.guildBuffLevelMap) player.guildBuffs = mapLevels(raw.guildBuffLevelMap, "/guild_buffs/");
    if (Array.isArray(raw.characterAchievements))
      player.achievements = Object.fromEntries(
        raw.characterAchievements
          .filter((a) => a?.isCompleted && a.achievementHrid?.startsWith("/achievements/"))
          .map((a) => [a.achievementHrid, true])
      );
    return { ...meta, player };
  }

  // Only the game's own character-selection endpoint is used for legacy account verification.
  async function plannerSiblingProofs(game, fetchCharacters = globalThis.fetch) {
    if (!fetchCharacters || !game.state.user?.createdAt) return {};
    const test = game.host.startsWith("test.");
    const domain = game.host.replace(/^test\./, "");
    const response = await fetchCharacters("https://" + (test ? "api-test." : "api.") + domain + "/v1/characters", {
      credentials: "include"
    });
    if (!response.ok) return {};
    const { characters } = await response.json();
    if (!Array.isArray(characters) || !characters.some((c) => Number(c.id) === Number(game.character.id))) return {};
    return Object.fromEntries(
      characters
        .slice(0, 4)
        .filter((c) => Number.isSafeInteger(c.id) && c.id > 0)
        .map((c) => [c.id, computeOwnerProof(game.host, game.state, { ...game.character, id: c.id })])
    );
  }

  // Invite history also contains passive roster observations. Only read confirmed profile views.
  function plannerInviteFragment(game, row, readFragment) {
    const viewed = row.requestedView === true || row.source === "chat" || row.source === "leaderboard";
    const p = row.progressSnapshot;
    const observedAt = Date.parse(row.viewedAt);
    if (!viewed || !p || !Number.isFinite(observedAt) || !/^character:\d+$/.test(row.playerKey)) return null;
    const raw = {
      sharableCharacter: { id: Number(row.playerKey.slice("character:".length)), name: row.characterName },
      characterSkills: p.skills,
      equippedAbilities: p.equippedAbilities,
      characterAchievements: p.achievements?.map((a) => ({ ...a, isCompleted: a.completed })),
      wearableItemMap:
        p.equipment && Object.fromEntries(p.equipment.map((i) => [i.slotHrid, { ...i, itemLocationHrid: i.slotHrid }])),
      characterHouseRoomMap: p.houseRooms && Object.fromEntries(p.houseRooms.map((r) => [r.roomHrid, r.level])),
      guildBuffLevelMap: p.guildBuffLevelMap ?? p.guildBuffs ?? row.guildBuffLevelMap,
      combatConsumables: p.combatConsumables ?? row.combatConsumables,
      foodItemHrids: p.foodItemHrids ?? row.foodItemHrids,
      drinkItemHrids: p.drinkItemHrids ?? row.drinkItemHrids,
      actionTypeFoodSlotsMap: p.actionTypeFoodSlotsMap ?? row.actionTypeFoodSlotsMap,
      actionTypeDrinkSlotsMap: p.actionTypeDrinkSlotsMap ?? row.actionTypeDrinkSlotsMap,
      abilityCombatTriggersMap: p.abilityCombatTriggersMap ?? row.abilityCombatTriggersMap,
      consumableCombatTriggersMap: p.consumableCombatTriggersMap ?? row.consumableCombatTriggersMap,
      triggerMap: p.triggerMap ?? row.triggerMap,
      slottedTalismans: p.slottedTalismans ?? row.slottedTalismans
    };
    return readFragment(game, raw, false, observedAt);
  }

  async function readPlannerInviteViews(game, idb, readFragment = globalThis.MwiPlannerViewedFragment) {
    const dbName = "mwi-guild-invite-tracker";
    if (!idb?.databases) return [];
    const namespace = location.hostname.toLowerCase() + "|character:" + game.character.id;
    return new Promise((resolve) => {
      let db,
        tx,
        settled = false;
      const latest = new Map();
      const timer = setTimeout(() => {
        try {
          tx?.abort();
        } catch {
          /* Already completed. */
        }
        finish();
      }, 3000);
      function finish() {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        db?.close();
        resolve([...latest.values()]);
      }
      function readCursor() {
        if (!db.objectStoreNames.contains("profileObservations")) return finish();
        tx = db.transaction("profileObservations", "readonly");
        tx.oncomplete = tx.onerror = tx.onabort = finish;
        const store = tx.objectStore("profileObservations");
        if (!store.indexNames.contains("namespace_viewed")) return finish();
        const range = IDBKeyRange.bound([namespace, ""], [namespace, []]);
        const cursor = store.index("namespace_viewed").openCursor(range);
        cursor.onsuccess = () => {
          const entry = cursor.result;
          if (settled || !entry) return;
          try {
            const fragment = plannerInviteFragment(game, entry.value, readFragment);
            if (fragment) {
              // The index visits ISO timestamps in order. Refresh the insertion order along with the fields.
              fragment.player = { ...latest.get(fragment.characterId)?.player, ...fragment.player };
              latest.delete(fragment.characterId);
              latest.set(fragment.characterId, fragment);
            }
          } catch {
            /* Skip one malformed old observation. */
          }
          entry.continue();
        };
      }
      Promise.resolve()
        .then(() => idb.databases())
        .then((names) => {
          if (settled || !names.some((entry) => entry.name === dbName)) return finish();
          const open = idb.open(dbName);
          open.onupgradeneeded = () => open.transaction.abort();
          open.onerror = finish;
          open.onsuccess = () => {
            db = open.result;
            if (settled) return db.close();
            try {
              readCursor();
            } catch {
              finish();
            }
          };
        })
        .catch(finish);
    });
  }

  let readerOptions;
  function linkReaderOptions() {
    if (readerOptions) return readerOptions;
    const itemKinds = Object.create(null),
      supplyFields = Object.create(null);
    for (const id of "/items/apple_gummy /items/apple_yogurt /items/attack_coffee /items/blackberry_cake /items/blackberry_donut /items/blueberry_cake /items/blueberry_donut /items/channeling_coffee /items/critical_coffee /items/cupcake /items/defense_coffee /items/donut /items/dragon_fruit_gummy /items/dragon_fruit_yogurt /items/dragon_scale_coffee /items/gummy /items/intelligence_coffee /items/lucky_coffee /items/magic_coffee /items/marsberry_cake /items/marsberry_donut /items/melee_coffee /items/mooberry_cake /items/mooberry_donut /items/orange_gummy /items/orange_yogurt /items/peach_gummy /items/peach_yogurt /items/plum_gummy /items/plum_yogurt /items/ranged_coffee /items/seal_of_attack_speed /items/seal_of_cast_speed /items/seal_of_combat_drop /items/seal_of_critical_rate /items/seal_of_damage /items/seal_of_rare_find /items/seal_of_wisdom /items/spaceberry_cake /items/spaceberry_donut /items/stamina_coffee /items/star_fruit_gummy /items/star_fruit_yogurt /items/strawberry_cake /items/strawberry_donut /items/super_attack_coffee /items/super_defense_coffee /items/super_intelligence_coffee /items/super_magic_coffee /items/super_melee_coffee /items/super_ranged_coffee /items/super_stamina_coffee /items/swiftness_coffee /items/ultra_attack_coffee /items/ultra_defense_coffee /items/ultra_intelligence_coffee /items/ultra_magic_coffee /items/ultra_melee_coffee /items/ultra_ranged_coffee /items/ultra_stamina_coffee /items/wisdom_coffee /items/yogurt".split(
      " "
    ))
      itemKinds[id] = "consumable";
    for (const id of "/items/acrobatic_hood /items/acrobatic_hood_refined /items/advanced_alchemy_charm /items/advanced_attack_charm /items/advanced_brewing_charm /items/advanced_cheesesmithing_charm /items/advanced_cooking_charm /items/advanced_crafting_charm /items/advanced_defense_charm /items/advanced_enhancing_charm /items/advanced_foraging_charm /items/advanced_intelligence_charm /items/advanced_magic_charm /items/advanced_melee_charm /items/advanced_milking_charm /items/advanced_ranged_charm /items/advanced_stamina_charm /items/advanced_tailoring_charm /items/advanced_task_badge /items/advanced_woodcutting_charm /items/alchemists_bottoms /items/alchemists_top /items/anchorbound_plate_body /items/anchorbound_plate_body_refined /items/anchorbound_plate_legs /items/anchorbound_plate_legs_refined /items/arcane_bow /items/arcane_crossbow /items/arcane_fire_staff /items/arcane_nature_staff /items/arcane_shield /items/arcane_water_staff /items/artificer_cape /items/artificer_cape_refined /items/azure_alembic /items/azure_boots /items/azure_brush /items/azure_buckler /items/azure_bulwark /items/azure_chisel /items/azure_enhancer /items/azure_gauntlets /items/azure_hammer /items/azure_hatchet /items/azure_helmet /items/azure_mace /items/azure_needle /items/azure_plate_body /items/azure_plate_legs /items/azure_pot /items/azure_shears /items/azure_spatula /items/azure_spear /items/azure_sword /items/bamboo_boots /items/bamboo_gloves /items/bamboo_hat /items/bamboo_robe_bottoms /items/bamboo_robe_top /items/basic_alchemy_charm /items/basic_attack_charm /items/basic_brewing_charm /items/basic_cheesesmithing_charm /items/basic_cooking_charm /items/basic_crafting_charm /items/basic_defense_charm /items/basic_enhancing_charm /items/basic_foraging_charm /items/basic_intelligence_charm /items/basic_magic_charm /items/basic_melee_charm /items/basic_milking_charm /items/basic_ranged_charm /items/basic_stamina_charm /items/basic_tailoring_charm /items/basic_task_badge /items/basic_woodcutting_charm /items/beast_boots /items/beast_bracers /items/beast_chaps /items/beast_hood /items/beast_tunic /items/birch_bow /items/birch_crossbow /items/birch_fire_staff /items/birch_nature_staff /items/birch_shield /items/birch_water_staff /items/bishops_codex /items/bishops_codex_refined /items/black_bear_shoes /items/blazing_trident /items/blazing_trident_refined /items/blooming_trident /items/blooming_trident_refined /items/brewers_bottoms /items/brewers_top /items/burble_alembic /items/burble_boots /items/burble_brush /items/burble_buckler /items/burble_bulwark /items/burble_chisel /items/burble_enhancer /items/burble_gauntlets /items/burble_hammer /items/burble_hatchet /items/burble_helmet /items/burble_mace /items/burble_needle /items/burble_plate_body /items/burble_plate_legs /items/burble_pot /items/burble_shears /items/burble_spatula /items/burble_spear /items/burble_sword /items/cedar_bow /items/cedar_crossbow /items/cedar_fire_staff /items/cedar_nature_staff /items/cedar_shield /items/cedar_water_staff /items/celestial_alembic /items/celestial_brush /items/celestial_chisel /items/celestial_enhancer /items/celestial_hammer /items/celestial_hatchet /items/celestial_needle /items/celestial_pot /items/celestial_shears /items/celestial_spatula /items/centaur_boots /items/chance_cape /items/chance_cape_refined /items/chaotic_flail /items/chaotic_flail_refined /items/cheese_alembic /items/cheese_boots /items/cheese_brush /items/cheese_buckler /items/cheese_bulwark /items/cheese_chisel /items/cheese_enhancer /items/cheese_gauntlets /items/cheese_hammer /items/cheese_hatchet /items/cheese_helmet /items/cheese_mace /items/cheese_needle /items/cheese_plate_body /items/cheese_plate_legs /items/cheese_pot /items/cheese_shears /items/cheese_spatula /items/cheese_spear /items/cheese_sword /items/cheesemakers_bottoms /items/cheesemakers_top /items/chefs_bottoms /items/chefs_top /items/chimerical_quiver /items/chimerical_quiver_refined /items/chrono_gloves /items/collectors_boots /items/colossus_plate_body /items/colossus_plate_legs /items/corsair_helmet /items/corsair_helmet_refined /items/cotton_boots /items/cotton_gloves /items/cotton_hat /items/cotton_robe_bottoms /items/cotton_robe_top /items/crafters_bottoms /items/crafters_top /items/crimson_alembic /items/crimson_boots /items/crimson_brush /items/crimson_buckler /items/crimson_bulwark /items/crimson_chisel /items/crimson_enhancer /items/crimson_gauntlets /items/crimson_hammer /items/crimson_hatchet /items/crimson_helmet /items/crimson_mace /items/crimson_needle /items/crimson_plate_body /items/crimson_plate_legs /items/crimson_pot /items/crimson_shears /items/crimson_spatula /items/crimson_spear /items/crimson_sword /items/culinary_cape /items/culinary_cape_refined /items/cursed_bow /items/cursed_bow_refined /items/dairyhands_bottoms /items/dairyhands_top /items/demonic_plate_body /items/demonic_plate_legs /items/dodocamel_gauntlets /items/dodocamel_gauntlets_refined /items/dragon_belt /items/earrings_of_armor /items/earrings_of_critical_strike /items/earrings_of_essence_find /items/earrings_of_gathering /items/earrings_of_rare_find /items/earrings_of_regeneration /items/earrings_of_resistance /items/enchanted_cloak /items/enchanted_cloak_refined /items/enchanted_gloves /items/enhancers_bottoms /items/enhancers_top /items/expert_alchemy_charm /items/expert_attack_charm /items/expert_brewing_charm /items/expert_cheesesmithing_charm /items/expert_cooking_charm /items/expert_crafting_charm /items/expert_defense_charm /items/expert_enhancing_charm /items/expert_foraging_charm /items/expert_intelligence_charm /items/expert_magic_charm /items/expert_melee_charm /items/expert_milking_charm /items/expert_ranged_charm /items/expert_stamina_charm /items/expert_tailoring_charm /items/expert_task_badge /items/expert_woodcutting_charm /items/eye_watch /items/fighter_necklace /items/flaming_robe_bottoms /items/flaming_robe_top /items/fluffy_red_hat /items/foragers_bottoms /items/foragers_top /items/frost_staff /items/furious_spear /items/furious_spear_refined /items/gatherer_cape /items/gatherer_cape_refined /items/gator_vest /items/gemini_gloves /items/gemini_gloves_refined /items/giant_pouch /items/ginkgo_bow /items/ginkgo_crossbow /items/ginkgo_fire_staff /items/ginkgo_nature_staff /items/ginkgo_shield /items/ginkgo_water_staff /items/gluttonous_pouch /items/gobo_boomstick /items/gobo_boots /items/gobo_bracers /items/gobo_chaps /items/gobo_defender /items/gobo_hood /items/gobo_shooter /items/gobo_slasher /items/gobo_smasher /items/gobo_stabber /items/gobo_tunic /items/grandmaster_alchemy_charm /items/grandmaster_attack_charm /items/grandmaster_brewing_charm /items/grandmaster_cheesesmithing_charm /items/grandmaster_cooking_charm /items/grandmaster_crafting_charm /items/grandmaster_defense_charm /items/grandmaster_enhancing_charm /items/grandmaster_foraging_charm /items/grandmaster_intelligence_charm /items/grandmaster_magic_charm /items/grandmaster_melee_charm /items/grandmaster_milking_charm /items/grandmaster_ranged_charm /items/grandmaster_stamina_charm /items/grandmaster_tailoring_charm /items/grandmaster_woodcutting_charm /items/granite_bludgeon /items/griffin_bulwark /items/griffin_bulwark_refined /items/griffin_chaps /items/griffin_tunic /items/grizzly_bear_shoes /items/guzzling_pouch /items/holy_alembic /items/holy_boots /items/holy_brush /items/holy_buckler /items/holy_bulwark /items/holy_chisel /items/holy_enhancer /items/holy_gauntlets /items/holy_hammer /items/holy_hatchet /items/holy_helmet /items/holy_mace /items/holy_needle /items/holy_plate_body /items/holy_plate_legs /items/holy_pot /items/holy_shears /items/holy_spatula /items/holy_spear /items/holy_sword /items/icy_robe_bottoms /items/icy_robe_top /items/infernal_battlestaff /items/jackalope_staff /items/knights_aegis /items/knights_aegis_refined /items/kraken_chaps /items/kraken_chaps_refined /items/kraken_tunic /items/kraken_tunic_refined /items/large_pouch /items/linen_boots /items/linen_gloves /items/linen_hat /items/linen_robe_bottoms /items/linen_robe_top /items/lumberjacks_bottoms /items/lumberjacks_top /items/luna_robe_bottoms /items/luna_robe_top /items/maelstrom_plate_body /items/maelstrom_plate_body_refined /items/maelstrom_plate_legs /items/maelstrom_plate_legs_refined /items/magicians_hat /items/magicians_hat_refined /items/magnetic_gloves /items/manticore_shield /items/marine_chaps /items/marine_tunic /items/marksman_bracers /items/marksman_bracers_refined /items/master_alchemy_charm /items/master_attack_charm /items/master_brewing_charm /items/master_cheesesmithing_charm /items/master_cooking_charm /items/master_crafting_charm /items/master_defense_charm /items/master_enhancing_charm /items/master_foraging_charm /items/master_intelligence_charm /items/master_magic_charm /items/master_melee_charm /items/master_milking_charm /items/master_ranged_charm /items/master_stamina_charm /items/master_tailoring_charm /items/master_woodcutting_charm /items/medium_pouch /items/necklace_of_efficiency /items/necklace_of_speed /items/necklace_of_wisdom /items/orions_belt /items/orions_belt_refined /items/orions_shield /items/orions_shield_refined /items/panda_gloves /items/pathbreaker_boots /items/pathbreaker_boots_refined /items/pathfinder_boots /items/pathfinder_boots_refined /items/pathseeker_boots /items/pathseeker_boots_refined /items/philosophers_earrings /items/philosophers_necklace /items/philosophers_ring /items/pincer_gloves /items/polar_bear_shoes /items/purpleheart_bow /items/purpleheart_crossbow /items/purpleheart_fire_staff /items/purpleheart_nature_staff /items/purpleheart_shield /items/purpleheart_water_staff /items/radiant_boots /items/radiant_gloves /items/radiant_hat /items/radiant_robe_bottoms /items/radiant_robe_top /items/rainbow_alembic /items/rainbow_boots /items/rainbow_brush /items/rainbow_buckler /items/rainbow_bulwark /items/rainbow_chisel /items/rainbow_enhancer /items/rainbow_gauntlets /items/rainbow_hammer /items/rainbow_hatchet /items/rainbow_helmet /items/rainbow_mace /items/rainbow_needle /items/rainbow_plate_body /items/rainbow_plate_legs /items/rainbow_pot /items/rainbow_shears /items/rainbow_spatula /items/rainbow_spear /items/rainbow_sword /items/ranger_necklace /items/red_culinary_hat /items/redwood_bow /items/redwood_crossbow /items/redwood_fire_staff /items/redwood_nature_staff /items/redwood_shield /items/redwood_water_staff /items/regal_sword /items/regal_sword_refined /items/reptile_boots /items/reptile_bracers /items/reptile_chaps /items/reptile_hood /items/reptile_tunic /items/revenant_chaps /items/revenant_tunic /items/ring_of_armor /items/ring_of_critical_strike /items/ring_of_essence_find /items/ring_of_gathering /items/ring_of_rare_find /items/ring_of_regeneration /items/ring_of_resistance /items/rippling_trident /items/rippling_trident_refined /items/rough_boots /items/rough_bracers /items/rough_chaps /items/rough_hood /items/rough_tunic /items/royal_fire_robe_bottoms /items/royal_fire_robe_bottoms_refined /items/royal_fire_robe_top /items/royal_fire_robe_top_refined /items/royal_nature_robe_bottoms /items/royal_nature_robe_bottoms_refined /items/royal_nature_robe_top /items/royal_nature_robe_top_refined /items/royal_water_robe_bottoms /items/royal_water_robe_bottoms_refined /items/royal_water_robe_top /items/royal_water_robe_top_refined /items/shoebill_shoes /items/sighted_bracers /items/silk_boots /items/silk_gloves /items/silk_hat /items/silk_robe_bottoms /items/silk_robe_top /items/sinister_cape /items/sinister_cape_refined /items/small_pouch /items/snail_shell_helmet /items/snake_fang_dirk /items/sorcerer_boots /items/soul_hunter_crossbow /items/spiked_bulwark /items/stalactite_spear /items/sundering_crossbow /items/sundering_crossbow_refined /items/tailors_bottoms /items/tailors_top /items/talisman_belt /items/taurus_slasher /items/taurus_slasher_refined /items/tome_of_healing /items/tome_of_the_elements /items/trainee_alchemy_charm /items/trainee_attack_charm /items/trainee_brewing_charm /items/trainee_cheesesmithing_charm /items/trainee_cooking_charm /items/trainee_crafting_charm /items/trainee_defense_charm /items/trainee_enhancing_charm /items/trainee_foraging_charm /items/trainee_intelligence_charm /items/trainee_magic_charm /items/trainee_melee_charm /items/trainee_milking_charm /items/trainee_ranged_charm /items/trainee_stamina_charm /items/trainee_tailoring_charm /items/trainee_woodcutting_charm /items/treant_shield /items/turtle_shell_body /items/turtle_shell_legs /items/umbral_boots /items/umbral_bracers /items/umbral_chaps /items/umbral_hood /items/umbral_tunic /items/vampire_fang_dirk /items/vampiric_bow /items/verdant_alembic /items/verdant_boots /items/verdant_brush /items/verdant_buckler /items/verdant_bulwark /items/verdant_chisel /items/verdant_enhancer /items/verdant_gauntlets /items/verdant_hammer /items/verdant_hatchet /items/verdant_helmet /items/verdant_mace /items/verdant_needle /items/verdant_plate_body /items/verdant_plate_legs /items/verdant_pot /items/verdant_shears /items/verdant_spatula /items/verdant_spear /items/verdant_sword /items/vision_helmet /items/vision_shield /items/watchful_relic /items/werewolf_slasher /items/wizard_necklace /items/wooden_bow /items/wooden_crossbow /items/wooden_fire_staff /items/wooden_nature_staff /items/wooden_shield /items/wooden_water_staff".split(
      " "
    ))
      itemKinds[id] = "equipment";
    for (const id of "/items/apple_gummy /items/apple_yogurt /items/blackberry_cake /items/blackberry_donut /items/blueberry_cake /items/blueberry_donut /items/cupcake /items/donut /items/dragon_fruit_gummy /items/dragon_fruit_yogurt /items/gummy /items/marsberry_cake /items/marsberry_donut /items/mooberry_cake /items/mooberry_donut /items/orange_gummy /items/orange_yogurt /items/peach_gummy /items/peach_yogurt /items/plum_gummy /items/plum_yogurt /items/spaceberry_cake /items/spaceberry_donut /items/star_fruit_gummy /items/star_fruit_yogurt /items/strawberry_cake /items/strawberry_donut /items/yogurt".split(
      " "
    ))
      supplyFields[id] = "food";
    for (const id of "/items/attack_coffee /items/channeling_coffee /items/critical_coffee /items/defense_coffee /items/dragon_scale_coffee /items/intelligence_coffee /items/lucky_coffee /items/magic_coffee /items/melee_coffee /items/ranged_coffee /items/stamina_coffee /items/super_attack_coffee /items/super_defense_coffee /items/super_intelligence_coffee /items/super_magic_coffee /items/super_melee_coffee /items/super_ranged_coffee /items/super_stamina_coffee /items/swiftness_coffee /items/ultra_attack_coffee /items/ultra_defense_coffee /items/ultra_intelligence_coffee /items/ultra_magic_coffee /items/ultra_melee_coffee /items/ultra_ranged_coffee /items/ultra_stamina_coffee /items/wisdom_coffee".split(
      " "
    ))
      supplyFields[id] = "drinks";
    readerOptions = { itemKinds, supplyFields };
    return readerOptions;
  }
  function fetchWithTimeout(url, options, timeoutMs) {
    if (typeof AbortController !== "function") return pageWindow.fetch(url, options);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    return Promise.resolve(pageWindow.fetch(url, { ...options, signal: controller.signal })).finally(() =>
      clearTimeout(timer)
    );
  }
  globalThis.MwiPlannerViewedFragment = (game, raw, loadout, at) =>
    plannerViewedFragment(game, raw, loadout, at, linkReaderOptions());
  function captureStableLinkGame() {
    const game = findMwiGameState();
    const chosen = new URLSearchParams(location.search).get("characterId");
    const userId = game.character.userID ?? game.character.userId;
    if (
      !["/game", "/game/"].includes(location.pathname) ||
      (chosen && Number(chosen) !== Number(game.character.id)) ||
      (userId && game.state.user?.id && Number(userId) !== Number(game.state.user.id))
    ) {
      throw Error("The selected character is changing");
    }
    const snapshot = capturePlannerCharacterMinimized(undefined, linkReaderOptions().itemKinds, true, game);
    delete snapshot.consumableStock;
    return { game, snapshot };
  }
  globalThis.MwiPlannerCaptureSnapshotSync = function () {
    const { snapshot } = captureStableLinkGame();
    delete snapshot.accountProof;
    return snapshot;
  };
  globalThis.MwiPlannerCaptureForLink = async function () {
    const { game, snapshot } = captureStableLinkGame();
    let teammate;
    try {
      teammate = captureViewedPlannerTeammate(game);
    } catch {
      /* The dialog may have closed. */
    }
    const teammates = teammate ? [teammate] : [];
    let party;
    const partyInfo = plannerPartyInfo(game);
    if (partyInfo !== undefined) {
      const current = plannerCurrentParty(game, partyInfo);
      const ownerKey = (game.host.startsWith("test.") ? "test:" : "live:") + game.character.id;
      const members = current.members.map((row) => {
        const member = {
          characterId: row.characterId,
          name: row.name,
          loadoutId: row.loadoutId,
          expectsSelectedLoadout: row.loadoutId > 0
        };
        if (teammate?.characterId === row.characterId && (!row.name || row.name === teammate.name)) {
          if (teammate.player) member.profile = teammate;
          if (teammate.preset)
            member.loadout = {
              ...teammate,
              selected: row.loadoutId > 0 && Number(teammate.preset.id) === row.loadoutId
            };
        }
        return member;
      });
      party = {
        ownerKey,
        id: current.id,
        observedAt: Date.now(),
        members,
        actionHrid: current.actionHrid,
        difficultyTier: current.difficultyTier
      };
    }
    // The guild reader only returns minimized records belonging to this character.
    try {
      teammates.push(...(pageWindow.__mwiGuildCreditBridge?.viewedForPlanner?.(game.character.id, game) || []));
    } catch {
      /* Optional assistant. */
    }
    const inviteRecords = Promise.resolve()
      .then(() => readPlannerInviteViews(game, pageWindow.indexedDB))
      .catch(() => []);
    if (snapshot.accountProof) {
      try {
        const proofs = await plannerSiblingProofs(game, (url, options) => fetchWithTimeout(url, options, 3000));
        if (Object.keys(proofs).length) snapshot.siblingProofs = proofs;
      } catch {
        /* The current character still has its own proof. */
      }
    }
    return {
      schema: "mwi-planner-sync-v2",
      snapshots: [snapshot],
      teammates: teammates.concat(await inviteRecords),
      party
    };
  };
})();


// ---- source/ui/planner-sidebar-link.js ----
// Keep this module identical across the assistants so each script can run independently.
/* global GM_setClipboard */
(function () {
  "use strict";

  if (
    typeof window === "undefined" ||
    window.top !== window.self ||
    window.location.protocol !== "https:" ||
    !/^(?:(?:www|test)\.)?milkywayidle(?:cn)?\.com$/i.test(window.location?.hostname ?? "")
  )
    return;

  const ownerAttribute = "data-layu-planner-sidebar-owner";
  const linkAttribute = "data-layu-planner-sidebar-link";
  const sidebarSelector = '[class*="NavigationBar_minorNavigationLinks__"]';
  const rowPrefix = "NavigationBar_minorNavigationLink__";
  function createPlannerNetwork(win, preferred = "https://layu.love") {
    const primary = "https://layu.love";
    const backup = "https://layu.shapez.ltd";
    const requested = String(preferred).replace(/\/+$/, "");
    const custom = ![primary, backup].includes(requested);
    let selected = custom ? requested : primary;
    let expires = 0;
    let pending;
    const listeners = new Set();

    function probe() {
      return new Promise((resolve) => {
        let image;
        let timer;
        let done = false;
        const finish = (ok) => {
          if (done) return;
          done = true;
          win.clearTimeout?.(timer);
          if (image) {
            image.onload = image.onerror = null;
            image.removeAttribute("src");
          }
          resolve(ok);
        };
        try {
          image = new win.Image();
          image.referrerPolicy = "no-referrer";
          image.onload = () => finish(image.naturalWidth > 0);
          image.onerror = () => finish(false);
          timer = win.setTimeout(() => finish(false), 2500);
          image.src = primary + "/favicon.ico?mwi_net=" + Date.now();
        } catch {
          finish(false);
        }
      });
    }

    function resolve() {
      if (custom || Date.now() < expires) return Promise.resolve(selected);
      if (pending) return pending;
      pending = probe().then((ok) => {
        selected = ok ? primary : backup;
        expires = Date.now() + (ok ? 60000 : 15000);
        pending = null;
        for (const listener of listeners) {
          try {
            listener(selected);
          } catch {
            /* A removed sidebar must not block navigation. */
          }
        }
        return selected;
      });
      return pending;
    }

    function watch(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }

    return {
      resolve,
      watch,
      current: () => selected,
      isFresh: () => custom || Date.now() < expires,
      invalidate: () => {
        expires = 0;
      }
    };
  }
  const network = createPlannerNetwork(window);
  let plannerUrl = network.current() + "/";
  network.watch((origin) => {
    plannerUrl = origin + "/";
    for (const link of document.querySelectorAll("a[" + linkAttribute + "]")) {
      try {
        const target = new URL(link.href);
        if (!["https://layu.love", "https://layu.shapez.ltd"].includes(target.origin)) continue;
        const next = origin + target.pathname + target.search + target.hash;
        if (link.href !== next) link.href = next;
      } catch {
        // Ignore malformed hrefs.
      }
    }
  });

  function readLocale() {
    let savedLocale;
    try {
      savedLocale = window.localStorage.getItem("i18nextLng");
    } catch {
      // The browser may block access to local storage.
    }
    return savedLocale || window.navigator?.language || document.documentElement?.lang || "en";
  }

  function isDesktopClient() {
    return (
      /\b(?:Electron|Valve Steam)\b/i.test(window.navigator?.userAgent || "") ||
      Boolean(window.process?.versions?.electron)
    );
  }

  function copyTextSync(text) {
    try {
      if (typeof GM_setClipboard === "function") {
        GM_setClipboard(text, "text");
        return true;
      }
    } catch {
      // Fall through to DOM and Clipboard API fallbacks.
    }
    let copied = false;
    const prevActive = document.activeElement;
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.cssText = "position:fixed;top:-9999px;left:-9999px;opacity:0";
      (document.body || document.documentElement)?.appendChild(ta);
      try {
        ta.focus({ preventScroll: true });
      } catch {
        ta.focus();
      }
      ta.select();
      copied = Boolean(document.execCommand?.("copy"));
      ta.remove();
    } catch {
      // Fall through to Clipboard API fallback.
    } finally {
      try {
        if (prevActive && prevActive.isConnected !== false && typeof prevActive.focus === "function") {
          prevActive.focus({ preventScroll: true });
        }
      } catch {
        // Ignore focus restoration errors.
      }
    }
    if (!copied) {
      try {
        if (typeof window.navigator?.clipboard?.writeText === "function") {
          window.navigator.clipboard.writeText(text).catch(() => {});
          return true;
        }
      } catch {
        // Ignore clipboard errors.
      }
    }
    return copied;
  }

  function copySnapshotForExternalBrowser() {
    try {
      const snap = globalThis.MwiPlannerCaptureSnapshotSync?.();
      if (!snap || !(Number(snap.characterId) > 0) || !snap.name) return false;
      return copyTextSync(JSON.stringify(snap));
    } catch {
      return false;
    }
  }

  function flashCopiedHint(link) {
    if (!link) return;
    const locale = readLocale();
    const hint = /^zh-(?:tw|hk|mo|hant)(?:-|$)/i.test(locale)
      ? "已複製，去瀏覽器貼上"
      : /^zh(?:-|$)/i.test(locale)
        ? "已复制，去浏览器粘贴"
        : "Copied, paste in browser";
    const original = link.dataset?.layuOrigText || link.textContent;
    if (link.dataset) link.dataset.layuOrigText = original;
    link.textContent = `${original} (${hint})`;
    window.clearTimeout(Number(link.dataset?.layuHintTimer || 0));
    const timer = window.setTimeout(() => {
      if (link.textContent.includes(hint)) link.textContent = link.dataset?.layuOrigText || original;
      if (link.dataset) delete link.dataset.layuHintTimer;
    }, 4500);
    if (link.dataset) link.dataset.layuHintTimer = String(timer);
  }

  function prepareClipboardFallback(link, route) {
    const copied = copySnapshotForExternalBrowser();
    if (copied && link) {
      link.href = `${plannerUrl}?mwi_entry=${route}&mwi_clip=1#${route}`;
      flashCopiedHint(link);
      window.clearTimeout(Number(link.dataset?.layuClipTimer || 0));
      const clipTimer = window.setTimeout(() => {
        if (link.dataset) delete link.dataset.layuClipTimer;
        if (link.href.includes("mwi_clip=1")) {
          try {
            const target = new URL(link.href);
            target.searchParams.delete("mwi_clip");
            link.href = target.href;
          } catch {
            // Ignore malformed hrefs.
          }
        }
      }, 5000);
      if (link.dataset) link.dataset.layuClipTimer = String(clipTimer);
    }
    return copied;
  }

  // Only a random rendezvous ID appears in the address. The new tab cannot navigate the game tab.
  function openPlanner(route, kind, readPayload) {
    const id = window.crypto.randomUUID();
    let target;
    const tab = window.open("about:blank", "_blank");
    if (!tab) return false;
    tab.opener = null;
    const payload = Promise.resolve()
      .then(readPayload)
      .catch(() => null);
    function stop() {
      window.clearInterval(timer);
      window.removeEventListener("message", ready);
    }
    async function ready(event) {
      if (
        !target ||
        event.origin !== target.origin ||
        event.source !== tab ||
        event.data?.type !== "mwi-planner-ready" ||
        event.data.id !== id
      )
        return;
      stop();
      const data = await payload;
      if (data && !tab.closed) {
        try {
          tab.postMessage({ type: "mwi-planner-delivery", id, kind, payload: data }, target.origin);
        } catch {
          // Ignore closed or unreachable target tab.
        }
      }
    }
    const deadline = Date.now() + 60000;
    const timer = window.setInterval(() => {
      if (tab.closed || Date.now() > deadline) return stop();
      if (target) {
        try {
          tab.postMessage({ type: "mwi-planner-offer", id }, target.origin);
        } catch {
          stop();
        }
      }
    }, 300);
    window.addEventListener("message", ready);
    network
      .resolve()
      .then((origin) => {
        if (tab.closed) return stop();
        target = new URL(origin);
        target.hash = route;
        if (kind === "bundle") target.searchParams.set("mwi_entry", route);
        target.searchParams.set("handoff", id);
        tab.location.replace(target.href);
      })
      .catch(() => stop());
    return true;
  }

  // Each isolated userscript world can launch its own room, even when another owns the sidebar.
  globalThis.MwiPlannerOpenLabyrinthRoom = (room) => openPlanner("simulator", "room", () => room);

  globalThis.MwiPlannerOpenRoomInOptimizer = (room) => openPlanner("labyrinth", "room", () => room);

  async function captureBundle() {
    const bundle = { schema: "mwi-planner-sync-v2", snapshots: [], teammates: [] };
    try {
      const capture = globalThis.MwiPlannerCaptureForLink;
      if (capture) return await capture();
    } catch {
      /* A game in transition may still have a cached snapshot on the planner side. */
    }
    return bundle;
  }

  function start() {
    const root = document.documentElement;
    // The DOM is shared even when the userscript manager gives each script its own sandbox.
    const clickOwner = "data-layu-planner-sidebar-handoff";
    const fallbackOwner = "data-layu-planner-sidebar-clip-fallback";
    if (!root.hasAttribute(fallbackOwner)) {
      root.setAttribute(fallbackOwner, "");
      const ownsHandoff = !root.hasAttribute(clickOwner);
      if (ownsHandoff) root.setAttribute(clickOwner, "");
      network.resolve();
      window.addEventListener("online", () => {
        network.invalidate();
        network.resolve();
      });
      window.addEventListener("focus", () => network.resolve());
      const followNativeLink = (event, link) => {
        if (network.isFresh()) return;
        event.preventDefault();
        network.resolve().then((origin) => {
          try {
            const target = new URL(link.href);
            link.href = origin + target.pathname + target.search + target.hash;
          } catch {
            // Keep existing href if malformed.
          }
          link.click();
        });
      };
      const onLinkClick = (event) => {
        if (!event.isTrusted || event.defaultPrevented || event.button !== (event.type === "auxclick" ? 1 : 0)) return;
        const link = event.target.closest?.(`a[${linkAttribute}]`);
        const route = link?.getAttribute(linkAttribute);
        if (!["labyrinth", "simulator"].includes(route)) return;
        if (isDesktopClient()) {
          if (event.type === "click") {
            prepareClipboardFallback(link, route);
            event.stopImmediatePropagation?.();
          }
          followNativeLink(event, link);
          return;
        }
        if (!ownsHandoff) return;
        if (openPlanner(route, "bundle", captureBundle)) {
          event.preventDefault();
        } else if (event.type === "click") {
          prepareClipboardFallback(link, route);
          followNativeLink(event, link);
        }
      };
      document.addEventListener("click", onLinkClick, true);
      document.addEventListener("auxclick", onLinkClick, true);
    }
    if (root.hasAttribute(ownerAttribute)) {
      if (!root.hasAttribute("data-layu-planner-sidebar-arrival")) {
        root.setAttribute("data-layu-planner-sidebar-arrival", "");
        const linkSel = "a[" + linkAttribute + "]";
        let upgradeQueued = false;
        const upgrade = () => {
          upgradeQueued = false;
          for (const link of root.querySelectorAll(linkSel)) {
            const route = link.getAttribute(linkAttribute);
            if (!["labyrinth", "simulator"].includes(route)) continue;
            if (link.href.includes("mwi_clip=1")) continue;
            const next = plannerUrl + "?mwi_entry=" + route + "#" + route;
            if (link.href !== next) link.href = next;
          }
        };
        const scheduleUpgrade = () => {
          if (upgradeQueued) return;
          upgradeQueued = true;
          if (typeof window.requestAnimationFrame === "function") {
            window.requestAnimationFrame(upgrade);
          } else {
            Promise.resolve().then(upgrade);
          }
        };
        const hasPlannerLink = (nodes) => {
          if (!nodes || !nodes.length) return false;
          for (let i = 0; i < nodes.length; i++) {
            const node = nodes[i];
            if (node?.nodeType === 1 && (node.matches?.(linkSel) || node.querySelector?.(linkSel))) {
              return true;
            }
          }
          return false;
        };
        new MutationObserver((records) => {
          for (let i = 0; i < records.length; i++) {
            if (hasPlannerLink(records[i].addedNodes) || hasPlannerLink(records[i].removedNodes)) {
              scheduleUpgrade();
              return;
            }
          }
        }).observe(root, { childList: true, subtree: true });
        upgrade();
      }
      return;
    }
    root.setAttribute("data-layu-planner-sidebar-arrival", "");
    root.setAttribute(ownerAttribute, "");

    let sidebar;
    const entries = ["labyrinth", "simulator"].map((route) => {
      const link = document.createElement("a");
      link.setAttribute(linkAttribute, route);
      link.href = `${plannerUrl}?mwi_entry=${route}#${route}`;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.style.cssText = "color:#ffadc9;text-decoration:none;overflow-wrap:anywhere";
      return link;
    });
    const [labyrinth, simulator] = entries;

    let lastLocale = "";
    function localize() {
      const locale = readLocale();
      if (locale === lastLocale) return;
      lastLocale = locale;
      const [hint, ...names] = /^zh-(?:tw|hk|mo|hant)(?:-|$)/i.test(locale)
        ? ["在新分頁開啟", "迷宮配裝優化 LAYU", "超級戰鬥模擬器 LAYU"]
        : /^zh(?:-|$)/i.test(locale)
          ? ["在新标签页打开", "迷宫配装优化 LAYU", "超级战斗模拟器 LAYU"]
          : ["opens in a new tab", "Labyrinth Gear Optimizer LAYU", "Super Combat Simulator LAYU"];
      entries.forEach((link, index) => {
        const name = names[index];
        if (link.dataset) link.dataset.layuOrigText = name;
        if (!link.dataset?.layuHintTimer && link.textContent !== name) {
          link.textContent = name;
        }
        const ariaLabel = `${name} (${hint})`;
        if (link.getAttribute?.("aria-label") !== ariaLabel) {
          link.setAttribute("aria-label", ariaLabel);
        }
      });
    }

    const isOwnEntry = (node) => {
      const el = node?.nodeType === 1 ? node : node?.parentElement;
      return Boolean(el && entries.some((entry) => entry === el || entry.contains?.(el)));
    };
    const localeObserver = new MutationObserver((records) => {
      if (records.every((record) => isOwnEntry(record.target))) return;
      localize();
    });

    let observingRoot = false;
    const sidebarObserver = new MutationObserver((records) => {
      if (!sidebar?.isConnected || records.some((record) => record.target === sidebar)) mount();
    });

    function watchSidebar() {
      if (sidebar?.isConnected) {
        if (observingRoot) {
          sidebarObserver.disconnect();
          observingRoot = false;
        } else {
          sidebarObserver.disconnect();
        }
        sidebarObserver.observe(sidebar, { childList: true });
        for (let ancestor = sidebar.parentElement; ancestor; ancestor = ancestor.parentElement) {
          sidebarObserver.observe(ancestor, { childList: true });
        }
      } else if (!observingRoot) {
        sidebarObserver.disconnect();
        sidebarObserver.observe(root, { childList: true, subtree: true });
        observingRoot = true;
      }
    }

    function mount() {
      const nextSidebar = sidebar?.isConnected ? sidebar : document.querySelector(sidebarSelector);
      if (nextSidebar !== sidebar) {
        localeObserver.disconnect();
        if (nextSidebar) localeObserver.observe(nextSidebar, { characterData: true, childList: true, subtree: true });
        sidebar = nextSidebar;
        watchSidebar();
      }
      if (!sidebar) return;

      for (const row of sidebar.children) {
        if (row.hasAttribute(linkAttribute)) continue;
        const rowClass = [...row.classList].find((name) => name.startsWith(rowPrefix));
        if (!rowClass) continue;

        localize();
        for (const link of entries) {
          if (link.className !== rowClass) link.className = rowClass;
        }
        // Third-party tools may prepend their own rows after this module starts.
        if (sidebar.firstElementChild !== labyrinth) sidebar.prepend(labyrinth);
        if (labyrinth.nextElementSibling !== simulator) labyrinth.after(simulator);
        return;
      }
    }

    watchSidebar();
    mount();
  }

  if (document.documentElement) start();
  else document.addEventListener("DOMContentLoaded", start, { once: true });
})();


// ---- source/runtime/entry.js ----
(function startAssets(root) {
  "use strict";
  const app = root.MWILayuAssetsPlugin;
  if (app.runtime) return;
  let controller = null, stopped = false, starting = false;
  async function mount() {
    if (stopped || starting || controller || !root.document.body) return;
    starting = true;
    try {
      await app.gameBridge.inject();
      if (stopped) return;
      app.styles.installStyles();
      controller = app.assetApplication.create();
    } catch (error) { console.error("[资产助手] 初始化失败，请刷新页面重试。", error); }
    finally { starting = false; }
  }
  app.runtime = Object.freeze({ destroy() { stopped = true; root.document.removeEventListener("DOMContentLoaded", mount); controller?.destroy(); } });
  if (root.document.body) mount();
  else root.document.addEventListener("DOMContentLoaded", mount, { once: true });
})(globalThis);

