const fs = require('fs');
const https = require('https');

const DEVTO_USER = 'gargpadmakar';

function fetchText(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 GitHub-Action-Sync',
        'Cache-Control': 'no-cache, no-store, must-revalidate',
        'Pragma': 'no-cache'
      }
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        return fetchText(res.headers.location).then(resolve, reject);
      }
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => resolve(data));
    });
    req.on('error', reject);
  });
}

async function fetchJson(url) {
  const data = await fetchText(url);
  return JSON.parse(data);
}

function mapTopic(tags, title) {
  const s = ((Array.isArray(tags) ? tags.join(' ') : '') + ' ' + (title || '')).toLowerCase();
  if (/security|crypto|encrypt|auth|guard|rasp|frida|tamper|token|ssl/.test(s)) return 'Security';
  if (/git|github|jenkins|ci[\s\/-]?cd|pipeline|deploy/.test(s)) return 'CI/CD & Git';
  if (/architecture|system[\s\/-]?design|kmp|multiplatform|repository|mvvm|library|retrofit|glide|task|saga|circuit|agentic|ai|machinelearning/.test(s)) return 'Architecture';
  return 'Android';
}

function calculateReadingTime(text) {
  if (!text) return 5;
  const clean = String(text).replace(/<[^>]+>/g, ' ').replace(/&[a-z0-9#]+;/gi, ' ');
  const words = (clean.match(/[\w\d\u00C0-\u024F]+/g) || []).length;
  return Math.max(3, Math.min(Math.ceil(words / 220), 30));
}

function normalizeDevArticle(d) {
  let img = d.cover_image || d.social_image || null;
  if (img && img.indexOf('dev-to-uploads.s3.us-east-2.amazonaws.com') !== -1) {
    const s3Match = img.match(/https%3A%2F%2F(dev-to-uploads[^\s\"'>&]+)/i);
    if (s3Match && s3Match[1]) {
      img = 'https://' + decodeURIComponent(s3Match[1]);
    }
  }
  return {
    title: d.title,
    description: d.description || '',
    url: d.url,
    date: new Date(d.published_at || d.published_timestamp).getTime(),
    readingTime: d.reading_time_minutes || calculateReadingTime(d.body_markdown || d.description),
    source: 'dev.to',
    topic: mapTopic(d.tag_list || d.tags || [], d.title),
    image: img
  };
}

(async () => {
  try {
    const ts = Date.now();
    console.log(`Fetching latest articles for ${DEVTO_USER}...`);

    // Fetch API with cache-buster AND RSS feed in parallel to bypass Fastly CDN list cache
    const [apiResult, rssResult] = await Promise.allSettled([
      fetchJson(`https://dev.to/api/articles?username=${DEVTO_USER}&per_page=30&_t=${ts}`),
      fetchText(`https://dev.to/feed/${DEVTO_USER}?_t=${ts}`)
    ]);

    const devArticles = apiResult.status === 'fulfilled' && Array.isArray(apiResult.value) ? apiResult.value : [];
    const rssXml = rssResult.status === 'fulfilled' && typeof rssResult.value === 'string' ? rssResult.value : '';

    if (!devArticles.length && !rssXml) {
      console.log('No articles found from Dev.to API or RSS.');
      return;
    }

    let blog = fs.readFileSync('blog/index.html', 'utf8');

    // Extract current INITIAL_ARTICLES
    const match = blog.match(/var INITIAL_ARTICLES = (\[[\s\S]*?\]);\s*setArticles/);
    if (!match) {
      console.error('Could not locate INITIAL_ARTICLES in blog/index.html');
      return;
    }

    let currentInitial;
    try {
      currentInitial = JSON.parse(match[1]);
    } catch (e) {
      console.error('Failed to parse current INITIAL_ARTICLES JSON:', e.message);
      return;
    }

    const existingUrls = new Set(currentInitial.map(a => a.url));
    const seenNewUrls = new Set();
    const newArticles = [];

    for (const d of devArticles) {
      if (d && d.url && !existingUrls.has(d.url) && !seenNewUrls.has(d.url)) {
        seenNewUrls.add(d.url);
        console.log(`Found NEW article via API: ${d.title}`);
        newArticles.push(normalizeDevArticle(d));
      }
    }

    // Check RSS feed for any brand-new articles not yet in Fastly's API list cache
    if (rssXml) {
      const linkMatches = [...rssXml.matchAll(/<item>[\s\S]*?<link>(https:\/\/dev\.to\/[^<]+)<\/link>/g)];
      for (const m of linkMatches) {
        const rssUrl = m[1].trim();
        if (!existingUrls.has(rssUrl) && !seenNewUrls.has(rssUrl)) {
          const slugMatch = rssUrl.match(/https:\/\/dev\.to\/[^/]+\/([^/?#]+)/);
          if (slugMatch && slugMatch[1]) {
            try {
              const single = await fetchJson(`https://dev.to/api/articles/${DEVTO_USER}/${slugMatch[1]}?_t=${ts}`);
              if (single && single.url && !existingUrls.has(single.url)) {
                seenNewUrls.add(single.url);
                console.log(`Found NEW article via RSS fallback: ${single.title}`);
                newArticles.push(normalizeDevArticle(single));
              }
            } catch (e) {
              console.warn(`Failed to fetch single article ${rssUrl}:`, e.message);
            }
          }
        }
      }
    }

    if (newArticles.length === 0) {
      console.log('All Dev.to articles are already up to date!');
      return;
    }

    // Prepend new articles and sort newest first
    const updatedInitial = newArticles.concat(currentInitial);
    updatedInitial.sort((a, b) => b.date - a.date);

    // Format JSON
    const formattedJson = '[\n' + updatedInitial.map(a => '      ' + JSON.stringify(a)).join(',\n') + '\n    ]';
    blog = blog.replace(match[1], formattedJson);

    // Update total count
    const totalCount = updatedInitial.length;
    blog = blog.replace(/\b\d+\+\s+in-depth articles/g, `${totalCount}+ in-depth articles`);
    blog = blog.replace(/<span class="val">\d+\+<\/span>\s*<span class="lbl">Articles<\/span>/g, `<span class="val">${totalCount}+</span><span class="lbl">Articles</span>`);

    // Auto-bump localStorage cache version so visitors get the update immediately
    blog = blog.replace(/pg_blog_articles_cache_v(\d+)/g, (_, v) => `pg_blog_articles_cache_v${Number(v) + 1}`);
    blog = blog.replace(/pg_blog_articles_time_v(\d+)/g, (_, v) => `pg_blog_articles_time_v${Number(v) + 1}`);

    fs.writeFileSync('blog/index.html', blog, 'utf8');
    console.log(`Successfully added ${newArticles.length} new articles! Total count: ${totalCount}`);

    // Update index.html
    if (fs.existsSync('index.html')) {
      let index = fs.readFileSync('index.html', 'utf8');
      index = index.replace(/>\d+<\/span>\+ Technical Publications/g, `>${totalCount}</span>+ Technical Publications`);
      index = index.replace(/>\d+<\/span> Articles on My Blog/g, `>${totalCount}</span> Articles on My Blog`);
      fs.writeFileSync('index.html', index, 'utf8');
      console.log(`Successfully updated index.html total count to ${totalCount}`);
    }
  } catch (err) {
    console.error('Sync failed:', err);
    process.exit(1);
  }
})();
