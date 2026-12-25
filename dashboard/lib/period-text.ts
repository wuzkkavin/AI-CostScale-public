/** 期間的名字要接在中文前後時用：「2026-12-01 至 2026-12-15」這種頭尾是數字的，和中文之間補半形空格。 */
export const periodText = (label: string) => label.replace(/^(?=[0-9A-Za-z])/, " ").replace(/(?<=[0-9A-Za-z])$/, " ");
