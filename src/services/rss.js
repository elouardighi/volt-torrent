'use strict';

/**
 * Minimal RSS/Atom reader used for auto-download rules.
 * No dependencies: RSS feeds are simple enough to parse with tags.
 */

function decodeEntities(s = '') {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'").replace(/&amp;/g, '&')
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)))
    .replace(/<[^>]+>/g, '')
    .trim();
}

function first(block, re) {
  const m = block.match(re);
  return m ? decodeEntities(m[1]) : '';
}

function parseItems(xml) {
  const items = [];
  const blocks = [
    ...(xml.match(/<item\b[\s\S]*?<\/item>/gi) || []),
    ...(xml.match(/<entry\b[\s\S]*?<\/entry>/gi) || [])
  ];
  for (const block of blocks) {
    const title = first(block, /<title[^>]*>([\s\S]*?)<\/title>/i);
    let link = first(block, /<link[^>]*>([\s\S]*?)<\/link>/i);
    if (!link) {
      const m = block.match(/<link\b[^>]*href=["']([^"']+)["']/i);
      if (m) link = decodeEntities(m[1]);
    }
    const guid = first(block, /<guid[^>]*>([\s\S]*?)<\/guid>/i)
      || first(block, /<id[^>]*>([\s\S]*?)<\/id>/i)
      || link || title;

    let enclosure = '';
    const enc = block.match(/<enclosure\b[^>]*url=["']([^"']+)["']/i);
    if (enc) enclosure = decodeEntities(enc[1]);

    const magnet = (block.match(/magnet:\?[^"'<\s]+/) || [])[0] || '';
    const torrentUrl = (block.match(/https?:\/\/[^"'<\s]+\.torrent\b/i) || [])[0] || '';

    const date = first(block, /<pubDate[^>]*>([\s\S]*?)<\/pubDate>/i)
      || first(block, /<updated[^>]*>([\s\S]*?)<\/updated>/i);

    items.push({
      title,
      link,
      guid,
      date,
      uri: magnet || torrentUrl || enclosure || link
    });
  }
  return items;
}

async function fetchFeed(url) {
  const res = await fetch(url, {
    headers: { 'user-agent': 'Volt/1.0 (+torrent client RSS reader)', accept: 'application/rss+xml, application/xml, text/xml, */*' },
    redirect: 'follow',
    signal: AbortSignal.timeout(20000)
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const xml = await res.text();
  return parseItems(xml);
}

function matches(item, filter) {
  const text = `${item.title} ${item.link}`;
  if (filter.include) {
    try {
      if (!new RegExp(filter.include, 'i').test(text)) return false;
    } catch { return false; }
  }
  if (filter.exclude) {
    try {
      if (new RegExp(filter.exclude, 'i').test(text)) return false;
    } catch { /* invalid regex: ignore */ }
  }
  return true;
}

module.exports = { parseItems, fetchFeed, matches };
