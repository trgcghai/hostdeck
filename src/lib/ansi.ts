export interface AnsiStyle {
  color?: string;
  backgroundColor?: string;
  bold?: boolean;
  dim?: boolean;
  italic?: boolean;
  underline?: boolean;
  inverse?: boolean;
  strike?: boolean;
}

export interface AnsiSpan {
  text: string;
  style: AnsiStyle;
}

export interface AnsiLine {
  text: string;
  spans: AnsiSpan[];
}

const ANSI_16 = [
  "#1e1e1e",
  "#cd3131",
  "#0dbc79",
  "#e5e510",
  "#2472c8",
  "#bc3fbc",
  "#11a8cd",
  "#e5e5e5",
  "#666666",
  "#f14c4c",
  "#23d18b",
  "#f5f543",
  "#3b8eea",
  "#d670d6",
  "#29b8db",
  "#ffffff",
];

const CUBE_LEVELS = [0, 95, 135, 175, 215, 255];

function clampByte(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(255, Math.round(value)));
}

function palette256(index: number): string {
  const safe = Math.max(0, Math.min(255, Math.round(index)));
  if (safe < 16) return ANSI_16[safe];
  if (safe < 232) {
    const offset = safe - 16;
    const r = CUBE_LEVELS[Math.floor(offset / 36)];
    const g = CUBE_LEVELS[Math.floor((offset % 36) / 6)];
    const b = CUBE_LEVELS[offset % 6];
    return `rgb(${r},${g},${b})`;
  }
  const gray = 8 + (safe - 232) * 10;
  return `rgb(${gray},${gray},${gray})`;
}

function clearStyle(style: AnsiStyle): void {
  delete style.color;
  delete style.backgroundColor;
  delete style.bold;
  delete style.dim;
  delete style.italic;
  delete style.underline;
  delete style.inverse;
  delete style.strike;
}

function applySgr(sequence: string, current: AnsiStyle): AnsiStyle {
  const next: AnsiStyle = { ...current };
  const rawParts = sequence === "" ? ["0"] : sequence.split(";");
  const parts = rawParts.map((part) => {
    if (part === "") return 0;
    const parsed = Number.parseInt(part, 10);
    return Number.isFinite(parsed) ? parsed : 0;
  });

  for (let index = 0; index < parts.length; index += 1) {
    const code = parts[index];
    if (code === 0) {
      clearStyle(next);
    } else if (code === 1) {
      next.bold = true;
    } else if (code === 2) {
      next.dim = true;
    } else if (code === 3) {
      next.italic = true;
    } else if (code === 4) {
      next.underline = true;
    } else if (code === 7) {
      next.inverse = true;
    } else if (code === 9) {
      next.strike = true;
    } else if (code === 22) {
      delete next.bold;
      delete next.dim;
    } else if (code === 23) {
      delete next.italic;
    } else if (code === 24) {
      delete next.underline;
    } else if (code === 27) {
      delete next.inverse;
    } else if (code === 29) {
      delete next.strike;
    } else if ((code >= 30 && code <= 37) || (code >= 90 && code <= 97)) {
      next.color = ANSI_16[code >= 90 ? code - 90 + 8 : code - 30];
    } else if (code === 39) {
      delete next.color;
    } else if ((code >= 40 && code <= 47) || (code >= 100 && code <= 107)) {
      next.backgroundColor = ANSI_16[code >= 100 ? code - 100 + 8 : code - 40];
    } else if (code === 49) {
      delete next.backgroundColor;
    } else if (code === 38 || code === 48) {
      const isForeground = code === 38;
      const mode = parts[index + 1];
      if (mode === 5) {
        const colorIndex = parts[index + 2];
        if (colorIndex !== undefined) {
          const color = palette256(colorIndex);
          if (isForeground) next.color = color;
          else next.backgroundColor = color;
        }
        index += 2;
      } else if (mode === 2) {
        const r = parts[index + 2];
        const g = parts[index + 3];
        const b = parts[index + 4];
        if (r !== undefined && g !== undefined && b !== undefined) {
          const color = `rgb(${clampByte(r)},${clampByte(g)},${clampByte(b)})`;
          if (isForeground) next.color = color;
          else next.backgroundColor = color;
        }
        index += 4;
      } else {
        index += 1;
      }
    }
  }
  return next;
}

/**
 * Parses terminal output (including SGR color/style sequences from
 * `tmux capture-pane -e`) into styled lines. Unknown control sequences are
 * safely skipped.
 */
export function parseAnsi(input: string): AnsiLine[] {
  const lines: AnsiLine[] = [];
  let spans: AnsiSpan[] = [];
  let lineText = "";
  let style: AnsiStyle = {};

  const appendText = (text: string) => {
    if (!text) return;
    lineText += text;
    const last = spans[spans.length - 1];
    if (last && last.style === style) {
      last.text += text;
    } else {
      spans.push({ text, style });
    }
  };

  const finishLine = () => {
    lines.push({ text: lineText, spans });
    spans = [];
    lineText = "";
  };

  let index = 0;
  while (index < input.length) {
    const char = input[index];
    if (char === "\x1b") {
      const next = input[index + 1];
      if (next === "[") {
        let end = index + 2;
        while (end < input.length) {
          const code = input.charCodeAt(end);
          if (code >= 0x40 && code <= 0x7e) break;
          end += 1;
        }
        if (end >= input.length) break;
        const final = input[end];
        if (final === "m") {
          const sequence = input.slice(index + 2, end);
          style = applySgr(sequence, style);
        }
        index = end + 1;
        continue;
      }
      if (next === "]") {
        let end = index + 2;
        while (end < input.length) {
          if (input[end] === "\x07") {
            end += 1;
            break;
          }
          if (input[end] === "\x1b" && input[end + 1] === "\\") {
            end += 2;
            break;
          }
          end += 1;
        }
        index = end;
        continue;
      }
      if (next === "(" || next === ")" || next === "*" || next === "+") {
        index += 3;
        continue;
      }
      index += 2;
      continue;
    }

    if (char === "\n") {
      finishLine();
      index += 1;
      continue;
    }
    if (char === "\r") {
      index += 1;
      continue;
    }

    const nextEscape = input.indexOf("\x1b", index);
    const nextNewline = input.indexOf("\n", index);
    const nextCarriage = input.indexOf("\r", index);
    let end = input.length;
    for (const candidate of [nextEscape, nextNewline, nextCarriage]) {
      if (candidate !== -1 && candidate < end) end = candidate;
    }
    appendText(input.slice(index, end));
    index = end;
  }

  if (lineText.length > 0 || spans.length > 0) {
    finishLine();
  }
  return lines;
}
