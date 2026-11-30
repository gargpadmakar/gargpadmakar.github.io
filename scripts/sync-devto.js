const fs = require('fs');
const https = require('https');

const DEVTO_USER = 'gargpadmakar';

function fetchJson(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'User-Agent': 'Mozilla/5.0 GitHub-Action-Sync' } }, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          resolve(JSON.parse(data));
        } catch (e) {
          reject(e);
        }
      });
    });
    req.on('error', reject);
  });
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

(async () => {
  try {
    console.log(`Fetching latest articles for ${DEVTO_USER}...`);
    const devArticles = await fetchJson(`https://dev.to/api/articles?username=${DEVTO_USER}&per_page=30`);
    if (!Array.isArray(devArticles) || !devArticles.length) {
      console.log('No articles found from Dev.to API.');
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
    } catch(e) {
      console.error('Failed to parse current INITIAL_ARTICLES JSON:', e.message);
      return;
    }

    const existingUrls = new Set(currentInitial.map(a => a.url));
    const newArticles = [];

    for (const d of devArticles) {
      if (!existingUrls.has(d.url)) {
        console.log(`Found NEW article: ${d.title}`);
        let img = d.cover_image || d.social_image || null;
        if (img && img.indexOf('dev-to-uploads.s3.us-east-2.amazonaws.com') !== -1) {
          const s3Match = img.match(/https%3A%2F%2F(dev-to-uploads[^\s\"'>&]+)/i);
          if (s3Match && s3Match[1]) {
            img = 'https://' + decodeURIComponent(s3Match[1]);
          }
        }
        newArticles.push({
          title: d.title,
          description: d.description || '',
          url: d.url,
          date: new Date(d.published_at || d.published_timestamp).getTime(),
          readingTime: d.reading_time_minutes || calculateReadingTime(d.description),
          source: 'dev.to',
          topic: mapTopic(d.tag_list || [], d.title),
          image: img
        });
      }
    }

    if (newArticles.length === 0) {
      console.log('All Dev.to articles are already up to date!');
      return;
    }

    // Prepend new articles
    const updatedInitial = newArticles.concat(currentInitial);
    updatedInitial.sort((a, b) => b.date - a.date);

    // Format formatted JSON
    const formattedJson = '[\n' + updatedInitial.map(a => '      ' + JSON.stringify(a)).join(',\n') + '\n    ]';
    blog = blog.replace(match[1], formattedJson);

    // Update total count
    const totalCount = updatedInitial.length;
    blog = blog.replace(/\b\d+\+\s+in-depth articles/g, `${totalCount}+ in-depth articles`);
    blog = blog.replace(/<span class="val">\d+\+<\/span>\s*<span class="lbl">Articles<\/span>/g, `<span class="val">${totalCount}+</span><span class="lbl">Articles</span>`);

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
