/**
 * Tên dòng model (opus, sonnet, astra, sol…) → ID mới nhất của dòng trên host. Thuần, dùng chung client/server.
 * Không ghi danh sách dòng hay phiên bản: mọi thứ đọc từ ID host trả, nên bản mới hơn tự được dùng.
 */

export type ModelEntry = { id: string; isSelectable?: boolean | null };

// claude-<dòng>-<phiên bản>[-<ngày 8 số>][<biến thể>] và gpt-<phiên bản>-<dòng>[<biến thể>].
const idPatterns = [
  { pattern: /^claude-(?<family>[a-z]+)-(?<version>\d{1,3}(?:-\d{1,3})*)(?:-\d{8})?(?<variant>\[[^\]]+\])?$/, separator: "-" },
  { pattern: /^gpt-(?<version>\d+(?:\.\d+)*)-(?<family>[a-z]+(?:-[a-z]+)*)(?<variant>\[[^\]]+\])?$/, separator: "." },
];

/** Dòng, phiên bản và hậu tố (`[1m]`) của một ID. ID không có phiên bản (vd. `opus[1m]`) trả undefined. */
export function parseModelId(id: string) {
  for (const { pattern, separator } of idPatterns) {
    const groups = id.match(pattern)?.groups;
    if (groups) return { family: groups.family!, version: groups.version!.split(separator).map(Number), variant: groups.variant ?? "" };
  }
}

function compareVersions(left: readonly number[], right: readonly number[]) {
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference) return difference;
  }
  return 0;
}

/** Cùng một model: cùng dòng và phiên bản (`[1m]`, ngày chỉ là biến thể). ID không có phiên bản thì so nguyên ID. */
export function sameModel(left: string, right: string) {
  const a = parseModelId(left);
  const b = parseModelId(right);
  return a && b ? a.family === b.family && !compareVersions(a.version, b.version) : left === right;
}

/**
 * Model chọn được có phiên bản cao nhất của dòng (bỏ trống `family` thì xét mọi dòng). Cùng phiên bản thì ưu tiên
 * bản không có hậu tố, rồi ID ngắn hơn (bản không gắn ngày), nên kết quả không phụ thuộc thứ tự host trả.
 */
export function latestModel<T extends ModelEntry>(models: readonly T[], family?: string): T | undefined {
  return models
    .flatMap((model) => {
      const parsed = parseModelId(model.id);
      return model.isSelectable !== false && parsed && (family === undefined || parsed.family === family)
        ? [{ model, ...parsed }] : [];
    })
    .sort((left, right) => compareVersions(right.version, left.version)
      || Number(Boolean(left.variant)) - Number(Boolean(right.variant))
      || left.model.id.length - right.model.id.length
      || left.model.id.localeCompare(right.model.id))[0]?.model;
}

/** `name` là tên dòng thì lấy bản mới nhất; không thì là ID đầy đủ (ghim), phải khớp đúng và chọn được. */
export function findModel<T extends ModelEntry>(models: readonly T[], name: string): T | undefined {
  return latestModel(models, name) ?? models.find(({ id, isSelectable }) => id === name && isSelectable !== false);
}
