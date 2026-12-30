/* ==========================================================================
   ULTRON — Breaking News & Shock Detector
   Monitors: Tech/AI & Science, World News, Finance/Crypto & Markets
   Uses free RSS feeds via rss2json CORS bridge with graceful offline fallback.
   ========================================================================== */

const FEEDS = {
  tech: {
    label: 'Tech & AI',
    url: 'https://feeds.bbci.co.uk/news/technology/rss.xml'
  },
  world: {
    label: 'World',
    url: 'https://feeds.bbci.co.uk/news/world/rss.xml'
  },
  finance: {
    label: 'Finance',
    url: 'https://feeds.bbci.co.uk/news/business/rss.xml'
  }
};

const SHOCK_KEYWORDS = [
  'breaking', 'urgent', 'emergency', 'crash', 'plunge', 'collapse', 'surge',
  'war', 'attack', 'crisis', 'strike', 'breakthrough', 'record', 'historic',
  'shutdown', 'hack', 'breach', 'ban', 'explosion', 'earthquake', 'recession',
  'ai ', 'artificial intelligence', 'quantum', 'bitcoin', 'crypto', 'fed '
];

function computeShockScore(title = '', desc = '') {
  const text = `${title} ${desc}`.toLowerCase();
  let score = 0;
  for (const kw of SHOCK_KEYWORDS) {
    if (text.includes(kw)) score += 1;
  }
  return Math.min(10, score * 2 + (title.includes('!') ? 1 : 0));
}

export async function fetchNewsRadar(topics = ['tech', 'world', 'finance']) {
  const selected = topics.length ? topics : ['tech', 'world', 'finance'];
  const items = [];
  const seen = new Set();

  await Promise.all(
    selected.map(async (topicKey) => {
      const feed = FEEDS[topicKey];
      if (!feed) return;
      try {
        const apiUrl = `https://api.rss2json.com/v1/api.json?rss_url=${encodeURIComponent(feed.url)}`;
        const res = await fetch(apiUrl);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (data.status === 'ok' && Array.isArray(data.items)) {
          for (const entry of data.items.slice(0, 6)) {
            const title = (entry.title || '').trim();
            const dedupKey = (entry.link || title).toLowerCase().trim();
            if (!title || seen.has(dedupKey)) continue;
            seen.add(dedupKey);
            const desc = (entry.description || '').replace(/<[^>]+>/g, '').trim();
            const shockScore = computeShockScore(title, desc);
            items.push({
              id: `${topicKey}_${entry.guid || entry.link || title}`,
              topic: topicKey,
              topicLabel: feed.label,
              title,
              summary: desc.slice(0, 180),
              link: entry.link || '#',
              pubDate: entry.pubDate || new Date().toISOString(),
              shockScore,
              isShock: shockScore >= 4
            });
          }
        }
      } catch {
        // Silently handled — fallback added if all feeds fail
      }
    })
  );

  if (items.length === 0) {
    return getFallbackNews();
  }

  return items.sort((a, b) => b.shockScore - a.shockScore || new Date(b.pubDate) - new Date(a.pubDate));
}

function getFallbackNews() {
  const now = new Date().toISOString();
  return [
    {
      id: 'demo_tech_1',
      topic: 'tech',
      topicLabel: 'Tech & AI',
      title: 'Breakthrough in frontier reasoning models reshapes personal AI assistants',
      summary: 'Next-generation multimodal systems push real-time voice and on-device planning into everyday phones.',
      link: 'https://news.google.com',
      pubDate: now,
      shockScore: 6,
      isShock: true
    },
    {
      id: 'demo_world_1',
      topic: 'world',
      topicLabel: 'World',
      title: 'Global leaders convene for emergency summit on energy & digital infrastructure',
      summary: 'Cross-border resilience plans take center stage as nations upgrade critical grid protections.',
      link: 'https://news.google.com',
      pubDate: now,
      shockScore: 5,
      isShock: true
    },
    {
      id: 'demo_finance_1',
      topic: 'finance',
      topicLabel: 'Finance',
      title: 'Markets react sharply to central bank rate outlook and tech earnings surge',
      summary: 'Equity indices and digital assets experience heightened volatility across Asian and US sessions.',
      link: 'https://news.google.com',
      pubDate: now,
      shockScore: 4,
      isShock: true
    }
  ];
}
