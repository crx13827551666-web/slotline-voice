// Synthetic training pairs: the earlier and later of two spoken offers.
// Parallel phrasing keeps the class totals equal and polite words neutral.
const examples = [
  ['i can make the first one', 'i can make the second one'],
  ['ill take the first option thanks', 'ill take the second option thanks'],
  ['the earlier one works for me', 'the later one works for me'],
  ['i prefer the earlier slot', 'i prefer the later slot'],
  ['the earlier time would be good', 'the later time would be good'],
  ['i will take the first slot', 'i will take the second slot'],
  ['give me the earliest appointment', 'give me the latest appointment'],
  ['the earliest one please', 'the latest one please'],
  ['i can only do the soonest opening', 'i can only do the last opening'],
  ['id like the soonest one', 'id like the last one'],
  ['as soon as possible', 'as late as possible'],
  ['as early as you can', 'as late as you can'],
  ['the sooner the better', 'the later the better'],
];

function features(words) {
  return [...words, ...words.slice(1).map((word, i) => words[i] + ' ' + word)];
}

// Multinomial naive Bayes with add-one smoothing. With equal class priors
// and feature totals, only the ratio of the two counts affects the odds.
const counts = new Map();
for (const pair of examples) {
  pair.forEach((phrase, label) => {
    for (const feature of features(phrase.split(' '))) {
      const count = counts.get(feature) ?? [1, 1];
      count[label]++;
      counts.set(feature, count);
    }
  });
}

/** Normalized speech, two chronological choices. null requests clarification. */
export function preferredOffer(text) {
  // A pause or a reference to the past can contain a valid choice word.
  if (/\b(?:one second|last time(?! slot\b))\b/.test(text)) return null;
  // "I will be late" describes arrival. "As late as possible" selects an offer.
  if (/\b(?:early|late)\b/.test(text) && !/\bas (?:early|late) as\b/.test(text)) return null;
  if (/\byou prefer\b/.test(text)) return null;
  const words = text.trim().split(/\s+/);
  // Negation and hedging are deliberately outside the training vocabulary.
  if (words.some((word) => !counts.has(word))) return null;
  let score = 0;
  for (const feature of features(words)) {
    const count = counts.get(feature);
    if (!count) continue; // New combinations of familiar words are fine.
    const weight = Math.log(count[1] / count[0]);
    if (score * weight < 0) return null; // Never outvote a conflicting choice.
    score += weight;
  }
  if (Math.abs(score) < Math.log(3)) return null;
  return score > 0 ? 1 : 0;
}
