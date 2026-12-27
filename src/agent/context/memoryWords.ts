/** 没有向量时按文字查找记忆，移植自 Alma 的 server-go/internal/memories/words.go。 */

/** 按文字查找的最低分。设置里的相似度阈值是余弦值，不适用于文字匹配。 */
const minimumScore = 0.05;
/** 长文本（例如整段对话）不要求与一条记忆共享超过这么多内容。 */
const enoughWeight = 4;
/** 至少共享一个词、一个双字组合或两个单字；只有一个字相同多半是巧合。 */
const minimumShared = 0.5;
const cjkCharWeight = 0.3;

/** 不体现主题的词；几乎每条记忆都以 user 或“用户”开头。 */
const stopWords = new Set(`the a an and or but of to in on at by for from with without as is are was were be been being am do does did
done have has had this that these those it its he she they them his her their we us our you your my me mine what which who whom how why
when where there here can could will would should may might must shall not no yes if then than so too very just also about into over
user users please ok okay
用户 什么 怎么 这个 那个 一个 我们 你们 他们 可以 没有 不是 就是 还是 但是 因为 所以 如果 一下 知道 现在 时候
ユーザー する です ます した して いる こと これ それ`.split(/\s+/u));

/** 单独出现时不计分的字，两个都在这里的组合也不计分。 */
const stopChars = new Set("的了是在我你他她它们和与及或就都而也很不有这那个一上下来去到说要会着没好吗呢吧啊呀么什怎请把被让给对从为以用户のはがをにでとてもしたすいるんだなかられ");

/** 文本里的词和各自的分量：其他文字按整词，连续的中日韩文字按双字组合，单字只计少量。 */
function textWords(text: string): Map<string, number> {
  const words = new Map<string, number>();
  const raise = (word: string, weight: number) => words.set(word, Math.max(words.get(word) ?? 0, weight));
  for (const [run] of text.toLowerCase().matchAll(
    /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+|(?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}])[\p{L}\p{Nd}\p{M}])+/gu
  )) {
    if (stopWords.has(run)) continue;
    const chars = [...run];
    if (!/^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(run)) {
      if (chars.length < 2 && !/\p{Nd}/u.test(run)) continue;
      // 复数也能找到单数。
      raise(run.length > 3 && run.endsWith("s") && !run.endsWith("ss") ? run.slice(0, -1) : run, 1);
      continue;
    }
    chars.forEach((char, index) => {
      if (!stopChars.has(char)) raise(char, cjkCharWeight);
      if (index === 0) return;
      const pair = chars[index - 1]! + char;
      const stops = Number(stopChars.has(chars[index - 1]!)) + Number(stopChars.has(char));
      if (stops === 2 || stopWords.has(pair)) return;
      raise(pair, stops === 1 ? 0.5 : 1);
    });
  }
  return words;
}

/** 按与 query 共享的文字给条目打分，高分在前，同分时较新的在前；越少见的词分量越重。 */
export function rankByWords<T extends { content: string; createdAt: string }>(query: string, entries: readonly T[]): Array<{ entry: T; score: number }> {
  const wanted = textWords(query);
  if (!wanted.size || !entries.length) return [];
  const held = [...entries].sort((left, right) => right.createdAt.localeCompare(left.createdAt))
    .map((entry) => ({ entry, words: textWords(entry.content) }));
  let total = 0;
  let base = 0;
  const weights = new Map<string, number>();
  for (const [word, weight] of wanted) {
    const count = held.filter(({ words }) => words.has(word)).length;
    const adjusted = count ? weight * Math.log(1 + held.length / count) / Math.log(1 + held.length) : weight;
    weights.set(word, adjusted);
    total += adjusted;
    base += weight;
  }
  total = Math.min(total, enoughWeight);
  const leastShared = Math.min(base, minimumShared);
  return held.flatMap(({ entry, words }) => {
    let sum = 0;
    let shared = 0;
    for (const word of words.keys()) {
      sum += weights.get(word) ?? 0;
      shared += wanted.get(word) ?? 0;
    }
    const score = Math.min(sum / total, 1);
    return shared >= leastShared && score >= minimumScore ? [{ entry, score }] : [];
  }).sort((left, right) => right.score - left.score);
}
