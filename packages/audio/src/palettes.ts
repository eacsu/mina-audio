/** Quiet to loud. The two theme ramps use the locked Abyssus · Vallum tokens. */
export const abyssus = ["#080A0D", "#111820", "#273746", "#607D99", "#9FC4E2", "#E7EEF4"];
export const vallum = ["#F8F7F2", "#EEECE5", "#DCE4E0", "#AFC2BC", "#637774", "#252A2A"];
export const audition = ["#000000", "#220937", "#641667", "#b52d60", "#ed5c28", "#ffb329", "#fff7a4"];
export const ocean = ["#0b1322", "#1c365e", "#106b89", "#2aa897", "#a4db8d", "#ffefb4"];
export const spectrumPalettes: Record<string, readonly string[] | undefined> = {
  "苍渊·白垣": undefined,
  Audition: audition,
  海洋: ocean,
  暖焰: ["#100c23", "#482477", "#9c2669", "#f35339", "#ffb257", "#fff9c5"],
  灰阶: ["#0a0a0a", "#ffffff"],
  高对比: ["#06030a", "#30128d", "#15b5ff", "#ffed53", "#ffffff"],
};
export function themePalette(node: Element) {
  const theme = node.closest("[data-theme]")?.getAttribute("data-theme");
  return theme === "abyssus" || (theme !== "vallum" && matchMedia("(prefers-color-scheme: dark)").matches)
    ? abyssus
    : vallum;
}
