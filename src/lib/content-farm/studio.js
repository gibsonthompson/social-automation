/**
 * Studio posts: captions written from what the video actually says.
 *
 * Videos from the VoiceAI Studio arrive with a `studio` block: the hook, the
 * one idea, the full on-screen script, every claim with its proof, the call
 * to action and the studio's own voice guide (brain/voice.md). Captions come
 * from that block only, never from a guess at one thumbnail frame, and they
 * can't add a claim or a number the video doesn't make.
 *
 * Path: src/lib/content-farm/studio.js
 */

import Anthropic from '@anthropic-ai/sdk';

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

const DEFAULT_BANNED = [
  'tackle', 'guru', 'snag', 'infra', 'roadmap', 'leverage', 'unlock', 'revolutionary', 'game-changer', 'game changer',
  'cheap', 'basic', 'easy', 'just another', 'simple tool', 'revolutionize', 'cutting-edge', 'seamless', 'synergy',
  'passive income', 'effortless', 'supercharge', 'skyrocket', 'ai employee', 'six figures',
];

const MAX_HASHTAGS = 5;

// Farm's existing analytics buckets, so studio posts still group in Insights.
const FORMAT_TO_TYPE = {
  'the client asks': 'faq',
  'say this not that': 'comparison',
  'say this, not that': 'comparison',
  'honest take': 'tip',
  'the math': 'stat',
  'watch it happen': 'process',
  'hear the call': 'scenario',
  'your brand on it': 'feature',
  'before the sales call': 'process',
  'one setting': 'tip',
};

export function farmTypeFor(format) {
  return FORMAT_TO_TYPE[String(format || '').trim().toLowerCase()] || 'tip';
}

export function farmPillarFor(pillar, format) {
  const p = String(pillar || '').toLowerCase();
  if (p.includes('name on it') || String(format || '').toLowerCase() === 'your brand on it') return 'promote';
  return 'educate';
}

// ── Checks ──────────────────────────────────────────────────────

const normNum = (s) => s.replace(/[,$%]/g, '').replace(/\.0+$/, '');

/** Every number a caption may use: the ones the video itself says. */
function allowedNumbers(studio) {
  const text = [
    studio.hook, studio.one_idea, studio.script, studio.cta,
    ...(studio.claims || []).map(c => `${c.claim} ${c.proof || ''}`),
  ].join(' ');
  return new Set((text.match(/\d[\d,]*(?:\.\d+)?/g) || []).map(normNum));
}

export function checkStudioCaption(caption, studio, business) {
  const issues = [];
  const ig = String(caption.instagram_caption || '');
  const fb = String(caption.facebook_caption || '');
  const both = `${ig}\n${fb}`;
  const hook = ig.split('\n').find(l => l.trim()) || '';

  if (!ig.trim()) issues.push('Instagram caption is empty.');
  if (!fb.trim()) issues.push('Facebook caption is empty.');
  if (/[\u2014\u2013\u2192\u2190]/.test(both)) issues.push('Contains an em dash, en dash or arrow. Use commas, periods or the word "then".');
  if (hook.split(/\s+/).filter(Boolean).length > 12) issues.push(`The first line is too long (${hook.split(/\s+/).length} words). Keep it under 12.`);
  if (/#\w/.test(both)) issues.push('Hashtags belong only in the hashtags array, never inside the caption text.');
  if (ig.split(/\s+/).length > 90) issues.push('Instagram caption is over 90 words. Cut it down.');
  if (/!/.test(hook)) issues.push('No exclamation marks in the first line.');

  const banned = [
    ...DEFAULT_BANNED,
    ...String(business.banned_words || '').split(',').map(w => w.trim().toLowerCase()).filter(Boolean),
    ...(studio.banned_words || []).map(w => String(w).toLowerCase()),
  ];
  for (const w of new Set(banned)) {
    if (w && new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(both)) issues.push(`Contains the banned word "${w}".`);
  }

  const allowed = allowedNumbers(studio);
  const used = (both.match(/\d[\d,]*(?:\.\d+)?/g) || []).map(normNum);
  const invented = [...new Set(used.filter(n => !allowed.has(n)))];
  if (invented.length) issues.push(`Uses numbers the video never says: ${invented.join(', ')}. Only use numbers from the hook, script or claims.`);

  if (/\b(we|our team) (saw|found|noticed|helped|built for)\b|\btoday we\b|\bour clients\b/i.test(both)) {
    issues.push('Narrates as "we" or invents a story. Talk to the agency owner as "you".');
  }

  const tags = caption.hashtags || [];
  if (!Array.isArray(tags)) issues.push('hashtags must be an array.');
  else if (tags.length > MAX_HASHTAGS) issues.push(`Use ${MAX_HASHTAGS} hashtags at most.`);

  return issues;
}

/** Full URLs only, never a bare domain. */
function fixUrls(text) {
  return String(text || '').replace(/(?<!https:\/\/)(?<!\/)\b(www\.)?myvoiceaiconnect\.com/gi, 'https://myvoiceaiconnect.com');
}

function cleanTags(tags) {
  return (Array.isArray(tags) ? tags : [])
    .map(t => String(t).replace(/^#/, '').replace(/[^A-Za-z0-9_]/g, ''))
    .filter(Boolean)
    .slice(0, MAX_HASHTAGS);
}

/** Used when the model can't produce a clean caption in two tries. Says only what the video says. */
export function fallbackCaption(studio) {
  const lines = [studio.hook, studio.one_idea, studio.cta].map(s => String(s || '').trim()).filter(Boolean);
  const ig = fixUrls(lines.join('\n\n'));
  return {
    instagram_caption: ig,
    facebook_caption: ig,
    hashtags: ['agencyowner', 'whitelabel', 'aireceptionist'],
    fallback: true,
  };
}

// ── Generation ──────────────────────────────────────────────────

function buildPrompt(studio, business, fixes) {
  const claims = (studio.claims || []).map((c, i) => `${i + 1}. ${c.claim}${c.proof ? ` (proof: ${c.proof})` : ''}`).join('\n');
  return `You write the post caption for a short vertical video from ${business.name}. The video is finished. Your caption goes under it on Instagram and Facebook.

THE STORY RULE
The viewer (an agency owner) is the hero. ${business.name} is the guide. Talk to the viewer as "you", about their clients, their agency, their money. Never make the product the hero, never narrate as "we".

THE VOICE (from the brand's own voice guide, follow it exactly)
${studio.voice || 'Plain, specific, straight, on their side. Short sentences. Numbers when true. No hype.'}

WHAT THE VIDEO SAYS (the only facts you may use)
- Hook on screen: ${studio.hook}
- The one idea: ${studio.one_idea}
- Who it's for and their moment: ${studio.audience || ''}
- Who would send it to whom: ${studio.send_to || ''}
- Full on-screen text and spoken words, in order:
${studio.script || ''}
- Claims (each one is proven in the video):
${claims || '(none)'}
- Call to action: ${studio.cta}

HARD RULES
- Never add a claim, number, price, time, result or customer that is not above. If a number isn't in the hook, script or claims, it can't be in the caption.
- No income promises, no "make $X a month".
- The first line restates the hook in different words, under 12 words, no exclamation mark.
- Then one or two short lines on what the viewer can do with it.
- Then the call to action. Any link is written in full as https://myvoiceaiconnect.com.
- No em dashes, en dashes, arrows, or emoji in the first line. At most one emoji in the whole caption, and none is fine.
- Hashtags go only in the hashtags array: ${MAX_HASHTAGS} at most, relevant to agency owners.
- Instagram: 30 to 80 words, short lines with blank lines between them.
- Facebook: 2 or 3 sentences, conversational, same facts, same call to action.
${fixes ? `\nFIX THESE PROBLEMS FROM YOUR LAST TRY\n${fixes}\n` : ''}
Return ONLY valid JSON, no markdown:
{"instagram_caption": "...", "facebook_caption": "...", "hashtags": ["..."]}`;
}

async function generateOnce(studio, business, fixes) {
  const response = await anthropic.messages.create({
    model: 'claude-sonnet-4-6',
    max_tokens: 900,
    messages: [{ role: 'user', content: buildPrompt(studio, business, fixes) }],
  });
  const text = response.content[0]?.text || '{}';
  const parsed = JSON.parse(text.replace(/```json\n?/g, '').replace(/```\n?/g, '').trim());
  return {
    instagram_caption: fixUrls(parsed.instagram_caption),
    facebook_caption: fixUrls(parsed.facebook_caption),
    hashtags: cleanTags(parsed.hashtags),
  };
}

/**
 * Two tries at a clean caption. If both fail the checks, falls back to a
 * caption built only from the hook, the one idea and the call to action, and
 * reports what went wrong so the reviewer sees it.
 */
export async function generateStudioCaption(studio, business) {
  let lastIssues = [];
  let fixes = '';
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const caption = await generateOnce(studio, business, fixes);
      lastIssues = checkStudioCaption(caption, studio, business);
      if (!lastIssues.length) return { caption, issues: [], attempts: attempt };
      fixes = lastIssues.map(i => `- ${i}`).join('\n');
    } catch (e) {
      lastIssues = [`Caption generation failed: ${e.message}`];
    }
  }
  return { caption: fallbackCaption(studio), issues: lastIssues, attempts: 2 };
}
