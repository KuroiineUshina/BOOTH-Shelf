import test from "node:test";
import assert from "node:assert/strict";

import {
  forgetHiddenItems,
  hideFreeItems,
  isFreeOnlyItem,
  mergeSyncedItems,
} from "../src/domain.js";
import {
  createOrganizationBackup,
  restoreOrganizationBackup,
  sanitizeState,
} from "../src/storage.js";
import { setLocale, t } from "../src/i18n.js";

function item(productId, sources) {
  return {
    key: `product:${productId}`,
    productId: String(productId),
    source: sources[0],
    sources,
    title: `Item ${productId}`,
    sellerName: "Shop",
    sellerUrl: "",
    imageUrl: "",
    productUrl: `https://booth.pm/ja/items/${productId}`,
    downloadFiles: [],
    sourcePageUrl: "",
    page: 1,
    orderOnPage: 0,
    locations: [],
  };
}

function baseState() {
  return {
    ...sanitizeState({}),
    items: [
      item(1, ["purchased"]),
      item(2, ["free"]),
      item(3, ["purchased", "free"]),
      item(4, ["gift", "free"]),
      item(5, ["free"]),
    ],
    folders: [{ id: "f1", name: "Folder", parentId: null, categoryId: null, createdAt: "2026-12-01T00:00:00.000Z" }],
    favorites: ["product:2", "product:3"],
    assignments: { "product:2": ["f1"], "product:3": ["f1"] },
  };
}

test("구매나 선물 없이 무료 보관함에만 있는 상품만 무료 상품으로 본다", () => {
  assert.equal(isFreeOnlyItem(item(2, ["free"])), true);
  assert.equal(isFreeOnlyItem(item(3, ["purchased", "free"])), false);
  assert.equal(isFreeOnlyItem(item(4, ["gift", "free"])), false);
  assert.equal(isFreeOnlyItem(item(1, ["purchased"])), false);
  assert.equal(isFreeOnlyItem(undefined), false);
});

test("선택한 무료 상품만 목록에서 지우고 폴더 배치와 즐겨찾기를 함께 푼다", () => {
  const { state, hiddenCount } = hideFreeItems(baseState(), ["product:1", "product:2", "product:3", "product:4"]);
  assert.equal(hiddenCount, 1);
  assert.deepEqual(state.items.map((entry) => entry.productId), ["1", "3", "4", "5"]);
  assert.deepEqual(state.hiddenItemKeys, ["product:2"]);
  assert.deepEqual(state.favorites, ["product:3"]);
  assert.deepEqual(state.assignments, { "product:3": ["f1"] });
});

test("고를 무료 상품이 없으면 상태를 바꾸지 않는다", () => {
  const before = baseState();
  const { state, hiddenCount } = hideFreeItems(before, ["product:1", "product:404"]);
  assert.equal(hiddenCount, 0);
  assert.equal(state, before);
});

test("다음 동기화는 지운 무료 상품을 다시 넣지 않지만 구매하면 다시 보여 준다", () => {
  const { state } = hideFreeItems(baseState(), ["product:2", "product:5"]);
  const synced = mergeSyncedItems(state, [
    item(1, ["purchased"]),
    item(2, ["free"]),
    item(5, ["purchased", "free"]),
    item(6, ["free"]),
  ], "2026-12-17T00:00:00.000Z");
  assert.deepEqual(synced.items.map((entry) => entry.productId), ["1", "5", "6"]);
  assert.deepEqual(synced.hiddenItemKeys, ["product:2", "product:5"]);

  const restored = mergeSyncedItems(forgetHiddenItems(synced), [item(2, ["free"])], "2026-12-17T01:00:00.000Z");
  assert.deepEqual(restored.items.map((entry) => entry.productId), ["2"]);
  assert.deepEqual(restored.hiddenItemKeys, []);
});

test("저장할 때 지운 상품 목록을 유지하고 잘못된 값과 남은 무료 상품을 걸러 낸다", () => {
  const stored = sanitizeState({
    items: [item(2, ["free"]), item(3, ["purchased", "free"])],
    hiddenItemKeys: ["product:2", "product:3", "free:9", "product:2", "bad", 42],
  });
  assert.deepEqual(stored.hiddenItemKeys, ["product:2", "product:3", "product:9"]);
  assert.deepEqual(stored.items.map((entry) => entry.productId), ["3"]);
  assert.deepEqual(sanitizeState({}).hiddenItemKeys, []);
});

test("정리 데이터 백업에 지운 무료 상품 목록을 담고, 예전 백업은 지금 목록을 유지한다", () => {
  const { state } = hideFreeItems(baseState(), ["product:2"]);
  const backup = createOrganizationBackup(state, new Date("2026-12-17T00:00:00.000Z"));
  assert.deepEqual(backup.data.hiddenItemKeys, ["product:2"]);

  const fresh = baseState();
  const restored = restoreOrganizationBackup(fresh, backup).state;
  assert.deepEqual(restored.hiddenItemKeys, ["product:2"]);
  assert.equal(restored.items.some((entry) => entry.key === "product:2"), false);

  const { hiddenItemKeys: _omitted, ...oldData } = backup.data;
  const kept = restoreOrganizationBackup(state, { ...backup, data: oldData }).state;
  assert.deepEqual(kept.hiddenItemKeys, ["product:2"]);
});

test("무료 상품 지우기 문구를 영어와 일본어로 보여 준다", () => {
  setLocale("en");
  assert.equal(t("목록에서 지운 무료 상품 {count}개", { count: 3 }), "3 free items removed from the list");
  setLocale("ja");
  assert.equal(t("무료 상품 목록에서 지우기"), "無料商品を一覧から外す");
  setLocale("ko");
});
