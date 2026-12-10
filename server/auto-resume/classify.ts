// Phân loại lỗi làm dừng một lượt theo câu chữ của provider: hook `agent.turn.after` chỉ có message và code.
// Câu mẫu lấy từ lỗi thật của Claude Code và Codex, xem test/auto-resume.test.mjs.
export type TurnFailure =
  // Hết giới hạn sử dụng của gói. resetsAt null khi câu lỗi không nêu giờ mở lại.
  | { kind: "limit"; resetsAt: string | null }
  // API hoặc mạng lỗi tạm thời, thử lại sau là được.
  | { kind: "transient" };

const minute = 60_000;
const day = 24 * 60 * minute;
// Giờ vừa trôi qua là lần mở lại vừa xong, không phải của ngày mai.
const justPassed = 10 * minute;
// Không gói nào có cửa sổ dài hơn một tháng; giờ xa hơn là đọc sai.
const longestWindow = 45 * day;
const maxText = 4_000;

const planLimit = /\b(?:hit|reached|exceeded) your (.{0,60}?)\s*\blimit\b/i;
const namedLimit = /(?<![a-z0-9])(?:usage|session|weekly|daily|monthly|\d+-hour|opus|sonnet)[\s_-]*limit[\s_-]*(?:reached|exceeded|hit)(?![a-z0-9])/i;
const quotaLimit = /\bquota (?:has been )?(?:reached|exceeded|exhausted)\b/i;
// "You've hit your rate limit" là giới hạn tốc độ ngắn hạn, không phải giới hạn của gói.
const speedLimit = /\b(?:rate|requests?|tokens?|concurren\w*|retry)\b/i;

const moneyName = /\b(?:spend|spending|credits?|budget|monthly)\b/i;
const money = /insufficient[\s_-]quota|exceeded your current quota|credit balance|out of credits|\bbilling\b|\bpayment\b|\bspend(?:ing)? (?:limit|cap)\b/i;
const credentials = /\bapi[\s_-]?key\b|\bunauthori[sz]ed\b|\bauthentication\b|\/login\b|\bforbidden\b|\bpermission denied\b/i;
const stopped = /\brequest was aborted\b|\b(?:turn|request|run) (?:was )?(?:cancell?ed|interrupted)\b|\b(?:aborted|cancell?ed|interrupted) by (?:the )?user\b/i;
const tooLong = /\bprompt is too long\b|\bcontext (?:window|length)\b|\bmaximum context\b/i;
// Tiến trình của provider chết, không phải mạng.
const providerGone = /\bprovider connection closed\b/i;

const httpStatus = /(?:\bAPI Error:?\s*\(?|\bHTTP(?:\/[\d.]+)?\s*(?:status|error)?:?\s*|\bstatus(?:\s*code)?"?:?\s*)(\d{3})\b/i;
const transientWords = new RegExp([
  "overloaded", "rate[\\s_-]*limit", "too many requests", "resource[\\s_-]+exhausted", "temporarily", "at capacity", "high demand",
  "time(?:d\\s)?[\\s-]?out", "\\bnetwork\\b", "connection (?:error|reset|refused|closed|lost|failed|interrupted)", "unable to connect",
  "failed to connect", "socket hang up", "fetch failed", "stream disconnected", "internal server error", "server error",
  "service unavailable", "bad gateway", "\\b(?:ECONNRESET|ECONNREFUSED|ECONNABORTED|ETIMEDOUT|ENOTFOUND|ENETUNREACH|ENETDOWN|EHOSTUNREACH|EAI_AGAIN|EPIPE)\\b",
].join("|"), "i");

const normalize = (text: string | null | undefined) => (text ?? "").slice(0, maxText).replace(/[’‘]/g, "'").trim();

// Tên của giới hạn gói trong câu lỗi ("5-hour", "usage", "monthly spend"), hoặc undefined khi không phải câu đó.
function limitName(text: string) {
  if (/\bnot your usage limit\b/i.test(text)) return;
  const name = planLimit.exec(text)?.[1];
  if (name !== undefined) return speedLimit.test(name) ? undefined : name;
  return namedLimit.test(text) || quotaLimit.test(text) ? "" : undefined;
}

// Câu báo hết giới hạn của gói, kể cả loại không tự mở lại (hết tiền): model khác vẫn có thể chạy được.
export function isLimitMessage(text?: string | null) {
  return limitName(normalize(text)) !== undefined;
}

// null: không tự chạy tiếp được (xác thực, yêu cầu sai, hết tiền, lượt bị huỷ, prompt quá dài, không rõ).
export function classifyFailure(error: { message: string; code?: string }, now: number): TurnFailure | null {
  const text = normalize(error.message);
  if (!text || stopped.test(text) || providerGone.test(text)) return null;
  const name = limitName(text);
  if (name !== undefined) {
    const resetsAt = readReset(text, now);
    if (resetsAt) return { kind: "limit", resetsAt };
    // Giới hạn tiền không nêu giờ mở lại thì chỉ người dùng gỡ được. Câu limit của Codex mời mua thêm credits nhưng
    // tên giới hạn là "usage", nên chỉ xét tên.
    return moneyName.test(name) || money.test(text) ? null : { kind: "limit", resetsAt: null };
  }
  const status = Number(httpStatus.exec(text)?.[1] ?? (/^\d{3}$/.test(error.code ?? "") ? error.code : NaN));
  if (status >= 500 && status < 600) return { kind: "transient" };
  if (money.test(text) || credentials.test(text) || tooLong.test(text)) return null;
  if (status >= 400 && status < 500) return status === 408 || status === 429 ? { kind: "transient" } : null;
  return transientWords.test(`${text}\n${error.code ?? ""}`) ? { kind: "transient" } : null;
}

const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const wallClock = /^(?:([a-z]{3})[a-z]*\.? (\d{1,2})(?:st|nd|rd|th)?(?:, (\d{4}))?(?:,| at)? )?(\d{1,2})(?::(\d{2}))? ?(am|pm)\b/i;
const unitMs = { d: day, h: 60 * minute, m: minute, s: 1_000 };

function readReset(text: string, now: number) {
  const time = readResetTime(text, now);
  return time !== null && time <= now + longestWindow ? new Date(time).toISOString() : null;
}

function readResetTime(text: string, now: number): number | null {
  // "Resets in 1h9m28s"
  const countdown = /\b(?:resets|try again) in ((?:\d+\s*(?:d|h|m|s)[a-z]*[\s,]*)+)/i.exec(text)?.[1];
  if (countdown) {
    return [...countdown.matchAll(/(\d+)\s*([dhms])/gi)]
      .reduce((total, [, amount, unit]) => total + Number(amount) * unitMs[unit!.toLowerCase() as keyof typeof unitMs], now);
  }
  // "resets 11:10pm (Asia/Saigon)", "try again at Dec 11th, 2026 3:56 PM." (không có múi giờ: giờ của máy này)
  const at = /\b(?:resets(?: at| on)?|try again at)\s+(.+)/i.exec(text)?.[1];
  const match = at && wallClock.exec(at);
  if (!match) return null;
  const timeZone = /\(([a-z_]+(?:\/[a-z0-9_+-]+)*)\)/i.exec(at)?.[1];
  const [, monthName, dayText, yearText, hourText, minuteText = "0", meridiem] = match;
  const hour = Number(hourText);
  if (hour < 1 || hour > 12 || Number(minuteText) > 59) return null;
  const minutes = ((hour % 12) + (meridiem!.toLowerCase() === "pm" ? 12 : 0)) * 60 + Number(minuteText);
  try {
    const today = clockParts(now, timeZone);
    if (!monthName) {
      const time = toInstant(today, minutes, timeZone);
      return time >= now - justPassed ? time : toInstant({ ...today, day: today.day + 1 }, minutes, timeZone);
    }
    const month = months.indexOf(monthName.toLowerCase());
    if (month < 0) return null;
    const date = { month, day: Number(dayText), year: yearText ? Number(yearText) : today.year };
    const time = toInstant(date, minutes, timeZone);
    // Ngày không kèm năm mà đã qua là của năm sau.
    return !yearText && time < now - day ? toInstant({ ...date, year: date.year + 1 }, minutes, timeZone) : time;
  } catch {
    // Tên múi giờ lạ.
    return null;
  }
}

type CalendarDay = { year: number; month: number; day: number };

function clockParts(time: number, timeZone: string | undefined) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric",
  }).formatToParts(time);
  const read = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((part) => part.type === type)?.value);
  const date = { year: read("year"), month: read("month") - 1, day: read("day") };
  return { ...date, asUtc: Date.UTC(date.year, date.month, date.day, read("hour"), read("minute"), read("second")) };
}

// Thời điểm đồng hồ ở múi giờ đó chỉ đúng giờ này.
function toInstant({ year, month, day: date }: CalendarDay, minutes: number, timeZone: string | undefined) {
  const wall = Date.UTC(year, month, date) + minutes * minute;
  const offsetAt = (time: number) => clockParts(time, timeZone).asUtc - Math.floor(time / 1_000) * 1_000;
  // Đọc lần hai để đúng khi múi giờ đổi (DST) giữa giá trị đoán và kết quả.
  return wall - offsetAt(wall - offsetAt(wall));
}
