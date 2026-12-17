import {
  buildAvatarProfileIds,
  buildLiteralSearchVariants,
  buildSearchVariants,
  findAvatarProfileIdsInText,
  normalizeSearchText,
} from "./search.js";

import { productCategorySearchLabels } from "./product-categories.js";

export const MAX_FOLDER_DEPTH = 3;

const collator = new Intl.Collator(["ko", "ja", "en"], {
  numeric: true,
  sensitivity: "base",
});
const itemSearchIndexCache = new WeakMap();

export function normalizeText(value) {
  return normalizeSearchText(value);
}

export function itemHasSource(item, source) {
  if (!item || !["purchased", "gift", "free"].includes(source)) return false;
  const sources = Array.isArray(item.sources) && item.sources.length
    ? item.sources
    : [item.source];
  return sources.includes(source);
}

// Only the free downloads library lists the item: not bought, not received as a gift.
export function isFreeOnlyItem(item) {
  return itemHasSource(item, "free")
    && !itemHasSource(item, "purchased")
    && !itemHasSource(item, "gift");
}

function isHiddenFreeItem(item, hiddenKeys) {
  return hiddenKeys.has(item?.key) && isFreeOnlyItem(item);
}

// Removes the chosen free-only items from the shelf and remembers their keys so a
// later sync leaves them out. Bought or gifted items are never removed this way.
export function hideFreeItems(state, itemKeys) {
  const requested = new Set(Array.isArray(itemKeys) ? itemKeys : []);
  const removedKeys = state.items
    .filter((item) => requested.has(item.key) && isFreeOnlyItem(item))
    .map((item) => item.key);
  if (!removedKeys.length) return { state, hiddenCount: 0 };
  const removed = new Set(removedKeys);
  const hiddenItemKeys = [...new Set([...(state.hiddenItemKeys || []), ...removedKeys])];
  return {
    hiddenCount: removedKeys.length,
    state: {
      ...state,
      items: state.items.filter((item) => !removed.has(item.key)),
      hiddenItemKeys,
      favorites: state.favorites.filter((key) => !removed.has(key)),
      assignments: Object.fromEntries(
        Object.entries(state.assignments).filter(([key]) => !removed.has(key)),
      ),
    },
  };
}

// Forgets the removed free items; the next full sync brings them back.
export function forgetHiddenItems(state) {
  return { ...state, hiddenItemKeys: [] };
}

export function getItemFolderIds(assignments, itemKey) {
  const value = assignments?.[itemKey];
  if (Array.isArray(value)) {
    return [...new Set(value.filter((folderId) => typeof folderId === "string" && folderId))];
  }
  return typeof value === "string" && value ? [value] : [];
}

function searchIndexForItem(item) {
  if (!item || typeof item !== "object") {
    return { title: [], seller: [], downloads: [], kinds: [], ownedAvatarIds: [] };
  }
  const cached = itemSearchIndexCache.get(item);
  if (cached) return cached;

  const downloads = (Array.isArray(item.downloadFiles) ? item.downloadFiles : [])
    .map((file) => ({
      file,
      variants: buildLiteralSearchVariants(`${file?.label || ""} ${file?.detail || ""}`),
    }));
  const detectedAvatarIds = new Set(
    downloads.flatMap(({ file }) => findAvatarProfileIdsInText(file?.label || "")),
  );

  const index = {
    title: buildLiteralSearchVariants(item.title),
    seller: buildLiteralSearchVariants(item.sellerName),
    downloads,
    kinds: productCategorySearchLabels(item.productCategory).map(buildLiteralSearchVariants),
    ownedAvatarIds: [...detectedAvatarIds],
  };
  itemSearchIndexCache.set(item, index);
  return index;
}

function variantsMatch(queryVariants, valueVariants) {
  return queryVariants.some((queryVariant) => (
    valueVariants.some((valueVariant) => valueVariant.includes(queryVariant))
  ));
}

export function matchingDownloadFiles(item, query) {
  const queryVariants = buildSearchVariants(query);
  if (!queryVariants.length) return [];
  return searchIndexForItem(item).downloads
    .filter(({ variants }) => variantsMatch(queryVariants, variants))
    .map(({ file }) => file);
}

export function getOwnedAvatarProfileIds(item) {
  return [...searchIndexForItem(item).ownedAvatarIds];
}

function searchableSupportedAvatarIds(item) {
  const ownedAvatarIds = getOwnedAvatarProfileIds(item);
  if (ownedAvatarIds.length) return ownedAvatarIds;
  return Array.isArray(item?.supportedAvatarIds) ? item.supportedAvatarIds : [];
}

function supportedAvatarIdsMatchingSet(item, queryAvatarIds) {
  if (!queryAvatarIds.size) return [];
  return searchableSupportedAvatarIds(item)
    .filter((profileId) => queryAvatarIds.has(profileId));
}

export function matchingSupportedAvatarIds(item, query) {
  return supportedAvatarIdsMatchingSet(item, new Set(buildAvatarProfileIds(query)));
}

function normalizeDownloadFileMetadata(file) {
  const label = String(file?.label || "").replace(/\s+/gu, " ").trim().slice(0, 240);
  if (!label) return null;
  return {
    label,
    detail: String(file?.detail || "").replace(/\s+/gu, " ").trim().slice(0, 120),
  };
}

export function setItemDownloadFiles(items, itemKey, files) {
  const itemIndex = items.findIndex((item) => item.key === itemKey);
  if (itemIndex < 0) throw new Error("상품을 찾을 수 없어요.");

  const seen = new Set();
  const nextFiles = [];
  for (const file of Array.isArray(files) ? files : []) {
    const normalized = normalizeDownloadFileMetadata(file);
    if (!normalized) continue;
    const signature = `${normalizeSearchText(normalized.label)}\u0000${normalizeSearchText(normalized.detail)}`;
    if (seen.has(signature)) continue;
    seen.add(signature);
    nextFiles.push(normalized);
  }

  const currentFiles = (Array.isArray(items[itemIndex].downloadFiles)
    ? items[itemIndex].downloadFiles
    : [])
    .map(normalizeDownloadFileMetadata)
    .filter(Boolean);
  const unchanged = currentFiles.length === nextFiles.length
    && currentFiles.every((file, index) => (
      file.label === nextFiles[index].label && file.detail === nextFiles[index].detail
    ));
  if (unchanged) return items;

  const nextItems = [...items];
  nextItems[itemIndex] = {
    ...items[itemIndex],
    downloadFiles: nextFiles,
  };
  return nextItems;
}

export function filterItems(items, filters = {}) {
  const {
    query = "",
    searchField = "all",
    source = "all",
    folderId = "all",
    favoritesOnly = false,
    favorites = [],
    assignments = {},
  } = filters;

  const queryVariants = buildSearchVariants(query);
  const queryAvatarIds = new Set(buildAvatarProfileIds(query));
  const favoriteSet = favorites instanceof Set ? favorites : new Set(favorites);

  return items.filter((item) => {
    if (source !== "all" && !itemHasSource(item, source)) return false;
    if (favoritesOnly && !favoriteSet.has(item.key)) return false;

    const assignedFolderIds = getItemFolderIds(assignments, item.key);
    if (folderId === "unfiled" && assignedFolderIds.length) return false;
    if (folderId !== "all" && folderId !== "unfiled" && !assignedFolderIds.includes(folderId)) {
      return false;
    }

    if (!queryVariants.length) return true;

    const searchIndex = searchIndexForItem(item);
    const titleMatches = variantsMatch(queryVariants, searchIndex.title);
    const sellerMatches = variantsMatch(queryVariants, searchIndex.seller);
    const downloadMatches = searchIndex.downloads.some(({ variants }) => (
      variantsMatch(queryVariants, variants)
    ));
    const supportMatches = supportedAvatarIdsMatchingSet(item, queryAvatarIds).length > 0;
    const kindMatches = searchIndex.kinds.some((variants) => variantsMatch(queryVariants, variants));

    if (searchField === "title") return titleMatches;
    if (searchField === "kind") return kindMatches;
    if (searchField === "seller") return sellerMatches;
    if (searchField === "download") return downloadMatches;

    // A product title can advertise every supported avatar even when the user
    // owns only one variation. In the combined search, confirmed download-file
    // variations take precedence over those product-wide title/description hits.
    if (
      queryAvatarIds.size
      && searchIndex.ownedAvatarIds.length
      && !searchIndex.ownedAvatarIds.some((profileId) => queryAvatarIds.has(profileId))
    ) return false;

    return titleMatches || sellerMatches || downloadMatches || kindMatches || supportMatches;
  });
}

function normalizeSort(sort) {
  if (typeof sort === "string") {
    if (sort === "title-asc") return { purchase: "off", name: "asc" };
    if (sort === "title-desc") return { purchase: "off", name: "desc" };
    if (sort === "purchase-desc") return { purchase: "desc", name: "off" };
    return { purchase: "asc", name: "off" };
  }

  const purchase = ["asc", "desc", "off"].includes(sort?.purchase) ? sort.purchase : "asc";
  const name = ["asc", "desc", "off"].includes(sort?.name) ? sort.name : "off";
  if (purchase === "off" && name === "off") return { purchase: "asc", name: "off" };
  return { purchase, name };
}

const SORT_KINDS = Object.freeze(["purchase", "name"]);

function normalizeSortPriority(priority) {
  const requestedKinds = Array.isArray(priority) ? priority : SORT_KINDS;
  return [...new Set([...requestedKinds, ...SORT_KINDS])]
    .filter((kind) => SORT_KINDS.includes(kind));
}

export function reorderSortPriority(priority, draggedKind, targetKind) {
  const normalizedPriority = normalizeSortPriority(priority);
  if (
    !SORT_KINDS.includes(draggedKind)
    || !SORT_KINDS.includes(targetKind)
    || draggedKind === targetKind
  ) {
    return normalizedPriority;
  }

  const targetIndex = normalizedPriority.indexOf(targetKind);
  const nextPriority = normalizedPriority.filter((kind) => kind !== draggedKind);
  nextPriority.splice(targetIndex, 0, draggedKind);
  return normalizeSortPriority(nextPriority);
}

export function updateSortMode(
  sort,
  lastSortDirection,
  kind,
  mode,
  sortPriority = SORT_KINDS,
) {
  const normalizedSort = normalizeSort(sort);
  const normalizedPriority = normalizeSortPriority(sortPriority);
  if (!["purchase", "name"].includes(kind) || !["off", "asc", "desc"].includes(mode)) {
    return {
      sort: normalizedSort,
      lastSortDirection: {
        purchase: ["asc", "desc"].includes(lastSortDirection?.purchase)
          ? lastSortDirection.purchase
          : "asc",
        name: ["asc", "desc"].includes(lastSortDirection?.name)
          ? lastSortDirection.name
          : "asc",
      },
      sortPriority: normalizedPriority,
    };
  }

  const otherKind = kind === "purchase" ? "name" : "purchase";
  const nextDirections = {
    purchase: ["asc", "desc"].includes(lastSortDirection?.purchase)
      ? lastSortDirection.purchase
      : "asc",
    name: ["asc", "desc"].includes(lastSortDirection?.name)
      ? lastSortDirection.name
      : "asc",
  };
  const nextSort = {
    purchase: ["asc", "desc", "off"].includes(sort?.purchase) ? sort.purchase : "asc",
    name: ["asc", "desc", "off"].includes(sort?.name) ? sort.name : "off",
    [kind]: mode,
  };

  if (mode === "off" && nextSort[otherKind] === "off") {
    nextSort[otherKind] = nextDirections[otherKind];
  } else if (mode !== "off") {
    nextDirections[kind] = mode;
  }

  return {
    sort: nextSort,
    lastSortDirection: nextDirections,
    sortPriority: normalizedPriority,
  };
}

export function sortItems(
  items,
  sort = { purchase: "asc", name: "off" },
  sortPriority = SORT_KINDS,
) {
  const result = [...items];
  const normalizedSort = normalizeSort(sort);
  const normalizedPriority = normalizeSortPriority(sortPriority);
  return result.sort((left, right) => {
    for (const kind of normalizedPriority) {
      if (normalizedSort[kind] === "off") continue;
      const direction = normalizedSort[kind] === "desc" ? -1 : 1;
      const order = kind === "name"
        ? collator.compare(left.title ?? "", right.title ?? "")
        : (left.globalOrder ?? Number.MAX_SAFE_INTEGER)
          - (right.globalOrder ?? Number.MAX_SAFE_INTEGER);
      if (order !== 0) return order * direction;
    }
    return collator.compare(String(left.key ?? ""), String(right.key ?? ""));
  });
}

export function setItemsFolderAssignment(items, folders, assignments, itemKeys, folderId) {
  const uniqueKeys = [...new Set(Array.isArray(itemKeys) ? itemKeys : [])];
  if (!uniqueKeys.length) throw new Error("옮길 상품을 선택해 주세요.");
  const availableKeys = new Set(items.map((item) => item.key));
  if (uniqueKeys.some((itemKey) => !availableKeys.has(itemKey))) {
    throw new Error("상품을 찾을 수 없어요.");
  }
  const normalizedFolderId = folderId || null;
  if (normalizedFolderId && !folders.some((folder) => folder.id === normalizedFolderId)) {
    throw new Error("폴더를 찾을 수 없어요.");
  }

  const nextAssignments = Object.fromEntries(
    Object.entries(assignments ?? {}).map(([assignedItemKey, folderIds]) => [
      assignedItemKey,
      getItemFolderIds(assignments, assignedItemKey),
    ]).filter(([, folderIds]) => folderIds.length),
  );
  for (const itemKey of uniqueKeys) {
    if (!normalizedFolderId) {
      delete nextAssignments[itemKey];
      continue;
    }
    nextAssignments[itemKey] = [...new Set([
      ...getItemFolderIds(assignments, itemKey),
      normalizedFolderId,
    ])];
  }
  return nextAssignments;
}

export function setItemFolderAssignment(items, folders, assignments, itemKey, folderId) {
  return setItemFolderAssignments(
    items,
    folders,
    assignments,
    itemKey,
    folderId ? [folderId] : [],
  );
}

export function setItemFolderAssignments(items, folders, assignments, itemKey, folderIds) {
  if (!items.some((item) => item.key === itemKey)) throw new Error("상품을 찾을 수 없어요.");
  const requestedFolderIds = [...new Set(Array.isArray(folderIds) ? folderIds.filter(Boolean) : [])];
  const availableFolderIds = new Set(folders.map((folder) => folder.id));
  if (requestedFolderIds.some((folderId) => !availableFolderIds.has(folderId))) {
    throw new Error("폴더를 찾을 수 없어요.");
  }

  const nextAssignments = Object.fromEntries(
    Object.entries(assignments ?? {}).map(([assignedItemKey]) => [
      assignedItemKey,
      getItemFolderIds(assignments, assignedItemKey),
    ]).filter(([, assignedFolderIds]) => assignedFolderIds.length),
  );
  if (requestedFolderIds.length) nextAssignments[itemKey] = requestedFolderIds;
  else delete nextAssignments[itemKey];
  return nextAssignments;
}

export function folderDepth(folders, folderId) {
  if (!folderId) return 0;

  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const visited = new Set();
  let depth = 0;
  let currentId = folderId;

  while (currentId) {
    if (visited.has(currentId)) return Number.POSITIVE_INFINITY;
    visited.add(currentId);

    const folder = byId.get(currentId);
    if (!folder) return Number.POSITIVE_INFINITY;
    depth += 1;
    currentId = folder.parentId ?? null;
  }

  return depth;
}

export function createCategory(categories, { name, id, createdAt }) {
  const trimmedName = String(name ?? "").trim();
  if (!trimmedName) throw new Error("카테고리 이름을 입력해 주세요.");
  if (trimmedName.length > 40) throw new Error("카테고리 이름은 40자 이하로 입력해 주세요.");
  if (categories.some((category) => normalizeText(category.name) === normalizeText(trimmedName))) {
    throw new Error("동일한 이름의 카테고리가 있어요.");
  }

  return [
    ...categories,
    {
      id: id ?? crypto.randomUUID(),
      name: trimmedName,
      order: categories.length,
      collapsed: false,
      createdAt: createdAt ?? new Date().toISOString(),
    },
  ];
}

export function renameCategory(categories, categoryId, name) {
  if (!categories.some((category) => category.id === categoryId)) {
    throw new Error("카테고리를 찾을 수 없어요.");
  }
  const trimmedName = String(name ?? "").trim();
  if (!trimmedName) throw new Error("카테고리 이름을 입력해 주세요.");
  if (trimmedName.length > 40) throw new Error("카테고리 이름은 40자 이하로 입력해 주세요.");
  if (categories.some((category) => (
    category.id !== categoryId
      && normalizeText(category.name) === normalizeText(trimmedName)
  ))) {
    throw new Error("동일한 이름의 카테고리가 있어요.");
  }

  return categories.map((category) => (
    category.id === categoryId ? { ...category, name: trimmedName } : category
  ));
}

export function toggleCategoryCollapsed(categories, categoryId) {
  if (!categories.some((category) => category.id === categoryId)) {
    throw new Error("카테고리를 찾을 수 없어요.");
  }
  return categories.map((category) => (
    category.id === categoryId
      ? { ...category, collapsed: !category.collapsed }
      : category
  ));
}

export function deleteCategoryAndReleaseFolders(categories, folders, categoryId) {
  if (!categories.some((category) => category.id === categoryId)) {
    throw new Error("카테고리를 찾을 수 없어요.");
  }
  return {
    categories: categories.filter((category) => category.id !== categoryId),
    folders: folders.map((folder) => (
      !folder.parentId && folder.categoryId === categoryId
        ? { ...folder, categoryId: null }
        : folder
    )),
  };
}

export function getDescendantIds(folders, folderId) {
  const childrenByParent = new Map();
  for (const folder of folders) {
    const parentId = folder.parentId ?? null;
    const children = childrenByParent.get(parentId) ?? [];
    children.push(folder.id);
    childrenByParent.set(parentId, children);
  }

  const descendants = new Set();
  const queue = [...(childrenByParent.get(folderId) ?? [])];

  while (queue.length) {
    const id = queue.shift();
    if (descendants.has(id)) continue;
    descendants.add(id);
    queue.push(...(childrenByParent.get(id) ?? []));
  }

  return descendants;
}

export function subtreeHeight(folders, folderId) {
  const childrenByParent = new Map();
  for (const folder of folders) {
    const parentId = folder.parentId ?? null;
    const children = childrenByParent.get(parentId) ?? [];
    children.push(folder.id);
    childrenByParent.set(parentId, children);
  }

  function height(id, visited = new Set()) {
    if (visited.has(id)) return Number.POSITIVE_INFINITY;
    const nextVisited = new Set(visited).add(id);
    const children = childrenByParent.get(id) ?? [];
    if (!children.length) return 1;
    return 1 + Math.max(...children.map((childId) => height(childId, nextVisited)));
  }

  return height(folderId);
}

export function canMoveFolder(folders, folderId, newParentId) {
  if (!folders.some((folder) => folder.id === folderId)) return false;
  if (folderId === newParentId) return false;
  if (newParentId && !folders.some((folder) => folder.id === newParentId)) return false;

  const descendants = getDescendantIds(folders, folderId);
  if (newParentId && descendants.has(newParentId)) return false;

  const parentDepth = newParentId ? folderDepth(folders, newParentId) : 0;
  const height = subtreeHeight(folders, folderId);
  return Number.isFinite(parentDepth) && Number.isFinite(height)
    && parentDepth + height <= MAX_FOLDER_DEPTH;
}

function normalizeFolderDescription(value) {
  const description = String(value ?? "").replace(/\s+/g, " ").trim();
  if (description.length > 160) throw new Error("폴더 설명은 160자 이하로 입력해 주세요.");
  return description;
}

export function createFolder(folders, {
  name,
  description = "",
  parentId = null,
  categoryId = null,
  id,
  createdAt,
}) {
  const trimmedName = String(name ?? "").trim();
  if (!trimmedName) throw new Error("폴더 이름을 입력해 주세요.");
  if (trimmedName.length > 40) throw new Error("폴더 이름은 40자 이하로 입력해 주세요.");
  if (parentId && folderDepth(folders, parentId) >= MAX_FOLDER_DEPTH) {
    throw new Error("폴더는 3계층까지만 만들 수 있어요.");
  }

  const normalizedCategoryId = parentId ? null : (categoryId || null);
  const siblings = folders.filter((folder) => (
    (folder.parentId ?? null) === parentId
      && (Boolean(parentId) || (folder.categoryId ?? null) === normalizedCategoryId)
  ));
  if (siblings.some((folder) => normalizeText(folder.name) === normalizeText(trimmedName))) {
    throw new Error("같은 위치에 동일한 이름의 폴더가 있어요.");
  }

  return [
    ...folders,
    {
      id: id ?? crypto.randomUUID(),
      name: trimmedName,
      description: normalizeFolderDescription(description),
      parentId,
      categoryId: normalizedCategoryId,
      order: siblings.length,
      createdAt: createdAt ?? new Date().toISOString(),
    },
  ];
}

export function renameFolder(folders, folderId, name, description) {
  const current = folders.find((folder) => folder.id === folderId);
  if (!current) throw new Error("폴더를 찾을 수 없어요.");

  const trimmedName = String(name ?? "").trim();
  if (!trimmedName) throw new Error("폴더 이름을 입력해 주세요.");
  if (trimmedName.length > 40) throw new Error("폴더 이름은 40자 이하로 입력해 주세요.");

  const hasDuplicate = folders.some((folder) => (
    folder.id !== folderId
      && (folder.parentId ?? null) === (current.parentId ?? null)
      && (Boolean(current.parentId)
        || (folder.categoryId ?? null) === (current.categoryId ?? null))
      && normalizeText(folder.name) === normalizeText(trimmedName)
  ));
  if (hasDuplicate) throw new Error("같은 위치에 동일한 이름의 폴더가 있어요.");
  const nextDescription = description === undefined
    ? (current.description ?? "")
    : normalizeFolderDescription(description);

  return folders.map((folder) => (
    folder.id === folderId ? { ...folder, name: trimmedName, description: nextDescription } : folder
  ));
}

export function moveFolder(folders, folderId, newParentId, newCategoryId = null) {
  const parentId = newParentId || null;
  if (!canMoveFolder(folders, folderId, parentId)) {
    throw new Error("해당 위치로 폴더를 이동할 수 없어요.");
  }

  const categoryId = parentId ? null : (newCategoryId || null);
  const siblingCount = folders.filter((folder) => (
    folder.id !== folderId
      && (folder.parentId ?? null) === parentId
      && (Boolean(parentId) || (folder.categoryId ?? null) === categoryId)
  )).length;

  return folders.map((folder) => (
    folder.id === folderId
      ? { ...folder, parentId, categoryId, order: siblingCount }
      : folder
  ));
}

export function deleteFolderAndPromote(folders, assignments, folderId) {
  const target = folders.find((folder) => folder.id === folderId);
  if (!target) throw new Error("폴더를 찾을 수 없어요.");

  const promotedParentId = target.parentId ?? null;
  const promotedCategoryId = promotedParentId ? null : (target.categoryId ?? null);
  const nextFolders = folders
    .filter((folder) => folder.id !== folderId)
    .map((folder) => (
      folder.parentId === folderId
        ? { ...folder, parentId: promotedParentId, categoryId: promotedCategoryId }
        : folder
    ));

  const nextAssignments = Object.fromEntries(
    Object.keys(assignments ?? {}).map((itemKey) => {
      const nextFolderIds = getItemFolderIds(assignments, itemKey)
        .flatMap((assignedFolderId) => (
          assignedFolderId === folderId
            ? (promotedParentId ? [promotedParentId] : [])
            : [assignedFolderId]
        ));
      return [itemKey, [...new Set(nextFolderIds)]];
    }).filter(([, assignedFolderIds]) => assignedFolderIds.length),
  );

  return { folders: nextFolders, assignments: nextAssignments };
}

export function buildFolderTree(folders, parentId = null) {
  return folders
    .filter((folder) => (folder.parentId ?? null) === parentId)
    .sort((left, right) => (left.order ?? 0) - (right.order ?? 0) || collator.compare(left.name, right.name))
    .map((folder) => ({
      ...folder,
      children: buildFolderTree(folders, folder.id),
    }));
}

export function getFolderPath(folders, folderId) {
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const path = [];
  const visited = new Set();
  let currentId = folderId;

  while (currentId) {
    if (visited.has(currentId)) return [];
    visited.add(currentId);
    const folder = byId.get(currentId);
    if (!folder) return [];
    path.unshift(folder);
    currentId = folder.parentId ?? null;
  }

  return path;
}

// A fresh sync replaces the item list but keeps favorites, folder placement and
// the avatar-support index of items that are still owned. Free items the user
// removed from the shelf stay out unless they are now bought or gifted.
export function mergeSyncedItems(previousState, items, syncedAt) {
  const previousItems = new Map(previousState.items.map((item) => [item.key, item]));
  const hiddenKeys = new Set(previousState.hiddenItemKeys || []);
  const keptItems = hiddenKeys.size
    ? items.filter((item) => !isHiddenFreeItem(item, hiddenKeys))
    : items;
  const mergedItems = keptItems.map((item) => {
    const previous = previousItems.get(item.key);
    if (!previous) return item;
    // Free items have no file list on the library page; keep files already read from item JSON.
    const preserveFreeDownloads = itemHasSource(item, "free")
      && !item.downloadFiles?.length
      && Boolean(previous.downloadFiles?.length);
    if (!previous.supportIndexedAt && !preserveFreeDownloads) return item;
    return {
      ...item,
      ...(previous.supportIndexedAt
        ? {
          supportedAvatarIds: [...(previous.supportedAvatarIds || [])],
          supportIndexedAt: previous.supportIndexedAt,
          supportIndexVersion: previous.supportIndexVersion,
          productCategory: previous.productCategory ?? null,
        }
        : {}),
      ...(preserveFreeDownloads
        ? { downloadFiles: previous.downloadFiles.map((file) => ({ ...file })) }
        : {}),
    };
  });
  const keys = new Set(mergedItems.map((item) => item.key));
  return {
    ...previousState,
    items: mergedItems,
    lastSyncedAt: syncedAt,
    favorites: previousState.favorites.filter((key) => keys.has(key)),
    assignments: Object.fromEntries(
      Object.keys(previousState.assignments).map((key) => [
        key,
        getItemFolderIds(previousState.assignments, key).filter(
          (folderId) => previousState.folders.some((folder) => folder.id === folderId),
        ),
      ]).filter(([key, folderIds]) => keys.has(key) && folderIds.length),
    ),
  };
}

export function mergeSupportIndex(currentItems, indexedItems) {
  const indexedByKey = new Map(indexedItems.map((item) => [item.key, item]));
  return currentItems.map((item) => {
    const indexed = indexedByKey.get(item.key);
    if (!indexed) return item;
    return {
      ...item,
      supportedAvatarIds: indexed.supportedAvatarIds,
      supportIndexedAt: indexed.supportIndexedAt,
      supportIndexVersion: indexed.supportIndexVersion,
      productCategory: indexed.productCategory ?? item.productCategory ?? null,
      // Free items have no file list in the library; indexing reads it from the item JSON.
      ...(!item.downloadFiles?.length && indexed.downloadFiles?.length
        ? { downloadFiles: indexed.downloadFiles.map((file) => ({ ...file })) }
        : {}),
    };
  });
}
