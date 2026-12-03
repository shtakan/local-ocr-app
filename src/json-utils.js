const FENCE_PATTERN = /\x60{3}(?:[a-zA-Z0-9_-]+)?\s*([\s\S]*?)\x60{3}/;

/**
 * Превращает сырой ответ модели в JSON.
 * 1. Убирает markdown-обёртку (три обратных апострофа, опционально с языком).
 * 2. Отрезает текст до первой { или [ и после последней } или ].
 * 3. Пытается распарсить и форматирует с отступом 2.
 */
export function extractJsonPayload(raw) {
  let text = String(raw == null ? "" : raw)
    .replace(/^\uFEFF/, "")
    .trim();

  const fenced = text.match(FENCE_PATTERN);
  if (fenced) text = fenced[1].trim();

  const firstJsonChar = text.search(/[{[]/);
  if (firstJsonChar > 0) text = text.slice(firstJsonChar);

  const lastJsonChar = Math.max(text.lastIndexOf("}"), text.lastIndexOf("]"));
  if (lastJsonChar !== -1 && lastJsonChar < text.length - 1) {
    text = text.slice(0, lastJsonChar + 1);
  }
  text = text.trim();

  try {
    const value = JSON.parse(text);
    return {
      ok: true,
      value: value,
      text: text,
      pretty: JSON.stringify(value, null, 2),
      error: "",
    };
  } catch (error) {
    return {
      ok: false,
      value: null,
      text: text,
      pretty: text,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
