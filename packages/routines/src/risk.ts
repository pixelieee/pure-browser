// Finds actions that may not be possible to undo, by the words on the element and by what the action sent when it was
// saved. A guess from names: it asks once too often rather than once too seldom, and it cannot see what a harmless name
// hides. The words are those of pure-computer.
import type { Verb } from "./record.js";

const ENGLISH = new RegExp(
  `\\b(${[
    "delet(e|es|ed|ing)|remov(e|es|ing)|eras(e|ing)|wip(e|ing)|discard|purge|destroy|trash|uninstall|(empty|clear)",
    "send|sending|submit|print|post|publish|share|reply|forward|invite|tweet",
    "pay|buy|purchase|order|checkout|check out|subscribe|unsubscribe|donate|transfer|withdraw|deposit|bid",
    "reset|overwrite|replace|format (disk|drive)|don'?t save|do not save|close without saving|factory",
    "approve|merge|deploy|release|sign|authori[sz]e|revoke",
    "shut ?down|restart|reboot|sign ?out|log ?out|log ?off",
  ].join("|")})\\b`,
  "i",
);
const CHINESE =
  /删除|刪除|移除|清空|清除|抹掉|抹除|格式化|丢弃|放弃|捨棄|不保存|不儲存|卸载|解除安裝|打印|列印|发送|發送|傳送|发出|提交|发布|發佈|发表|發表|发帖|分享|回复|转发|邀请|支付|付款|购买|購買|下单|结算|結帳|转账|轉帳|提现|充值|订阅|退订|捐款|重置|重設|覆盖|覆蓋|替换|取代|批准|同意|授权|撤销授权|合并|部署|签署|关机|重启|注销|退出登录|登出/;
const YES = /^(ok|okay|yes|confirm|continue|proceed|agree|accept|i agree|是|是的|好|好的|确定|確定|确认|確認|继续|繼續|同意)[!.。]?$/i;

/** `btnDeleteAll`, `delete_all` and full-width or split letters become plain words. */
const plain = (text: string) =>
  text
    .normalize("NFKC")
    .replace(/[\u00ad\u200b-\u200f\u2060\ufeff&]/g, "")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_\-.]+/g, " ")
    .replace(/[’`]/g, "'");

const riskyWord = (text: string): string | undefined => ENGLISH.exec(plain(text))?.[0] ?? CHINESE.exec(plain(text))?.[0];

/** What is known of an action that is judged. */
export interface Judged {
  do: Verb;
  value?: string;
  element?: { role: string; name: string; id?: string; dialog?: string };
  dialog?: { type: string; message: string };
  sends?: boolean;
  deletes?: boolean;
}

/** What makes an action possibly irreversible, in words for the agent, or undefined. */
export function risk({ do: verb, value, element, dialog, sends, deletes }: Judged): string | undefined {
  if (deletes) return "it sent a DELETE request";
  if (verb === "dialog") {
    const word = riskyWord(dialog?.message ?? "");
    if (value !== "accept") return undefined;
    if (word) return `it answers a question with the word ${JSON.stringify(word)}`;
    return dialog?.type === "confirm" ? "the page asks before it does this" : undefined;
  }
  if (verb === "press") return sends && /(^|[ +])Enter$/.test(value ?? "") ? "the Enter key sent something" : undefined;
  if (verb !== "click" || !element) return undefined;
  const label = element.name;
  // Of an id only what follows the attribute's name is said about the element.
  const word = riskyWord(label) ?? riskyWord(element.id?.replace(/^[\w-]+=/, "") ?? "");
  if (word) return `the word ${JSON.stringify(word)} on the ${element.role}`;
  if (!label) return `the ${element.role} has no name that says what it does`;
  const asked = YES.test(plain(label).trim()) ? riskyWord(element.dialog ?? "") : undefined;
  return asked ? `it answers a question with the word ${JSON.stringify(asked)}` : undefined;
}
