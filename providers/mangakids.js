/**
 * Manga-Kids (RO) provider for Nuvio
 * Hermes-safe: ES5/Promise chains only (no async/await, no eval, no Node built-ins).
 * Requires a Romanian IP/VPN. Fails fast with [] if geo-blocked.
 */

var SITE_BASE = 'https://manga-kids.com';
var WP_BASE = SITE_BASE + '/wp-json/wp/v2';
var UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
var TIMEOUT_MS = 4500;
var HARD_BUDGET_MS = 11500;

var _armCache = {};
var _alCache = {};
var _catCache = {};
var _postCache = {};

var ROMAN = { i: 1, ii: 2, iii: 3, iv: 4, v: 5, vi: 6, vii: 7, viii: 8, ix: 9, x: 10 };

function makeErr(code, msg) {
  var e = new Error(msg);
  e.code = code;
  return e;
}

function isGeoBlocked(text) {
  return /not available for this area|urban vpn proxy|veepn/i.test(String(text || ''));
}

function isCfChallenge(text) {
  return /just a moment|challenge-platform|cf-browser-verification/i.test(String(text || ''));
}

function decodeHtml(s) {
  return String(s || '')
    .replace(/&#x([0-9a-f]+);/gi, function (_, h) { return String.fromCharCode(parseInt(h, 16)); })
    .replace(/&#(\d+);/g, function (_, d) { return String.fromCharCode(parseInt(d, 10)); })
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#039;|&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ');
}

function normalizeTitle(s) {
  var out = decodeHtml(s).toLowerCase();
  try {
    out = out.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  } catch (_) {}
  return out
    .replace(/['’`]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function getOrigin(url) {
  var m = String(url || '').match(/^(https?:\/\/[^/?#]+)/i);
  return m ? m[1] : '';
}

function absUrl(raw, origin) {
  var u = decodeHtml(raw).trim();
  if (!u) return '';
  if (/^\/\//.test(u)) return 'https:' + u;
  if (/^https?:\/\//i.test(u)) return u;
  if (u.charAt(0) === '/' && origin) return origin + u;
  return u;
}

function clampBudget(deadlineTs, maxMs) {
  if (!deadlineTs) return maxMs;
  var left = deadlineTs - Date.now();
  return left < maxMs ? left : maxMs;
}

function httpGet(url, opts, timeoutMs) {
  opts = opts || {};
  timeoutMs = Math.max(500, timeoutMs || TIMEOUT_MS);
  return new Promise(function (resolve, reject) {
    if (typeof fetch !== 'function') return reject(new Error('fetch unavailable'));
    var settled = false;
    var timer = setTimeout(function () {
      if (settled) return;
      settled = true;
      reject(makeErr('TIMEOUT', 'Timed out: ' + url));
    }, timeoutMs);
    var req = { method: opts.method || 'GET', headers: opts.headers || { 'User-Agent': UA } };
    if (opts.body !== undefined) req.body = opts.body;
    Promise.resolve().then(function () { return fetch(url, req); }).then(function (res) {
      if (!res) throw new Error('Empty response');
      if (settled) return;
      return res.text().then(function (text) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ ok: res.ok, status: res.status, url: res.url || url, text: text });
      });
    }).catch(function (err) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
  });
}

function checkSiteBlock(res) {
  if (isGeoBlocked(res.text)) {
    throw makeErr('GEO_BLOCKED', 'Manga-Kids geo-blocked: enable a Romanian VPN and retry.');
  }
  if (isCfChallenge(res.text)) {
    throw makeErr('CF_CHALLENGE', 'Manga-Kids returned a Cloudflare challenge.');
  }
}

function fetchWpJson(url) {
  return httpGet(url, {
    headers: { 'User-Agent': UA, 'Accept': 'application/json' }
  }, TIMEOUT_MS).then(function (res) {
    checkSiteBlock(res);
    if (!res.ok) throw new Error('WP HTTP ' + res.status);
    return JSON.parse(res.text);
  });
}

function parseSeasonSegment(raw) {
  var txt = decodeHtml(raw)
    .replace(/\((?:tv|rosub|ro-sub|subtitrat[^)]*|tradus[^)]*)\)/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  var isSpecial = /\b(movie|film|ova|specials?|recap)\b/i.test(txt);

  // Strip part/cour first so "Part II" is not mistaken for Season 2.
  var withoutPart = txt.replace(/\b(?:part|cour)\s*(?:\d+|ii|iii|iv)\b/gi, ' ').replace(/\s+/g, ' ').trim();
  var season = null;
  var m;

  if ((m = withoutPart.match(/(\d{1,2})\s*(?:st|nd|rd|th)\s*season/i))) {
    season = parseInt(m[1], 10);
  } else if ((m = withoutPart.match(/\bseason\s*0*(\d{1,2})\b/i))) {
    season = parseInt(m[1], 10);
  } else if ((m = withoutPart.match(/\bs(\d{1,2})\b/i))) {
    season = parseInt(m[1], 10);
  } else if ((m = withoutPart.match(/\bseason\s*(ii|iii|iv|v|vi|vii|viii)\b/i))) {
    season = ROMAN[m[1].toLowerCase()] || null;
  } else if ((m = withoutPart.match(/(?:^|\s)(ii|iii|iv|v|vi|vii|viii)$/i))) {
    season = ROMAN[m[1].toLowerCase()] || null;
  }

  var stripped = withoutPart
    .replace(/\b\d{1,2}\s*(?:st|nd|rd|th)\s*season\b/gi, ' ')
    .replace(/\bseason\s*(?:0*\d{1,2}|ii|iii|iv|v|vi|vii|viii)\b/gi, ' ')
    .replace(/\bs\d{1,2}\b/gi, ' ')
    .replace(/(?:^|\s)(ii|iii|iv|v|vi|vii|viii)$/i, ' ')
    .trim();

  return {
    fullNorm: normalizeTitle(txt),
    baseNorm: normalizeTitle(stripped),
    season: season,
    isSpecial: isSpecial
  };
}

function getArmIds(tmdbId, mediaType) {
  var key = tmdbId + '|' + mediaType;
  if (_armCache[key]) return Promise.resolve(_armCache[key]);
  var url = 'https://arm.haglund.dev/api/v2/themoviedb?id=' + encodeURIComponent(tmdbId);
  return httpGet(url, {
    headers: { 'Accept': 'application/json', 'User-Agent': UA }
  }, 4500).then(function (res) {
    if (!res.ok) return [];
    var arr = JSON.parse(res.text);
    if (!Array.isArray(arr)) return [];
    var primary = [];
    var rest = [];
    var seen = {};
    for (var i = 0; i < arr.length; i++) {
      var it = arr[i];
      if (!it || !it.anilist) continue;
      var alId = parseInt(it.anilist, 10);
      if (!alId || seen[alId]) continue;
      seen[alId] = true;
      var mt = String(it.media || '').toUpperCase();
      var want = mediaType === 'movie' ? (mt === 'MOVIE') : (mt !== 'MOVIE');
      if (want) primary.push(alId);
      else rest.push(alId);
    }
    var out = primary.length ? primary : rest;
    _armCache[key] = out;
    return out;
  }).catch(function () { return []; });
}

function getAnilistNode(alId) {
  if (_alCache[alId]) return Promise.resolve(_alCache[alId]);
  var q = 'query($id:Int){Media(id:$id,type:ANIME){id format episodes title{romaji english}synonyms relations{edges{relationType node{id type format}}}}}';
  return httpGet('https://graphql.anilist.co', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Accept': 'application/json', 'User-Agent': UA },
    body: JSON.stringify({ query: q, variables: { id: alId } })
  }, 4500).then(function (res) {
    if (!res.ok) return null;
    var data = JSON.parse(res.text);
    var media = data && data.data && data.data.Media ? data.data.Media : null;
    if (media) _alCache[alId] = media;
    return media;
  }).catch(function () { return null; });
}

function collectTitles(node) {
  var out = [];
  if (!node) return out;
  var t = node.title || {};
  if (t.romaji) out.push(t.romaji);
  if (t.english) out.push(t.english);
  if (Array.isArray(node.synonyms)) {
    for (var i = 0; i < node.synonyms.length; i++) {
      if (node.synonyms[i]) out.push(node.synonyms[i]);
    }
  }
  return out;
}

function pickSequelId(node) {
  var edges = (node && node.relations && node.relations.edges) || [];
  var fallback = null;
  for (var i = 0; i < edges.length; i++) {
    var ed = edges[i];
    if (!ed || ed.relationType !== 'SEQUEL' || !ed.node) continue;
    var nd = ed.node;
    if (nd.type && nd.type !== 'ANIME') continue;
    var fmt = String(nd.format || '').toUpperCase();
    if (fmt === 'TV' || fmt === 'TV_SHORT') return nd.id;
    if (!fallback && fmt === 'ONA') fallback = nd.id;
  }
  return fallback;
}

function walkSequels(startNode, targetSeason) {
  var chain = [startNode];
  var maxHops = Math.min(Math.max(targetSeason - 1, 0), 5);
  var step = function (curr, hop) {
    if (!curr || hop >= maxHops) return Promise.resolve(chain);
    var nextId = pickSequelId(curr);
    if (!nextId) return Promise.resolve(chain);
    return getAnilistNode(nextId).then(function (nextNode) {
      if (!nextNode) return chain;
      chain.push(nextNode);
      return step(nextNode, hop + 1);
    });
  };
  return step(startNode, 0);
}

function resolveMetadata(tmdbId, mediaType, seasonNum) {
  return getArmIds(tmdbId, mediaType).then(function (ids) {
    if (!ids.length) return null;
    return getAnilistNode(ids[0]).then(function (root) {
      if (!root) return null;
      var chainPromise = (mediaType === 'tv' && seasonNum > 1)
        ? walkSequels(root, seasonNum)
        : Promise.resolve([root]);

      return chainPromise.then(function (chain) {
        var baseTitles = collectTitles(root);
        var seasonTitles = chain.length > 1 ? collectTitles(chain[chain.length - 1]) : [];
        if (mediaType !== 'tv' || seasonNum === 1 || chain.length >= seasonNum) {
          return {
            displayTitle: (root.title && (root.title.english || root.title.romaji)) || '',
            baseTitles: baseTitles,
            seasonTitles: seasonTitles
          };
        }
        var extraIds = ids.slice(1, 5);
        return Promise.all(extraIds.map(getAnilistNode)).then(function (extras) {
          for (var i = 0; i < extras.length; i++) {
            if (!extras[i]) continue;
            var et = collectTitles(extras[i]);
            var ok = false;
            for (var j = 0; j < et.length; j++) {
              if (parseSeasonSegment(et[j]).season === seasonNum) { ok = true; break; }
            }
            if (ok) seasonTitles = seasonTitles.concat(et);
          }
          return {
            displayTitle: (root.title && (root.title.english || root.title.romaji)) || '',
            baseTitles: baseTitles,
            seasonTitles: seasonTitles
          };
        });
      });
    });
  });
}

function buildSearchTerms(meta) {
  var terms = [];
  var seen = {};
  var add = function (raw) {
    var clean = decodeHtml(raw)
      .replace(/\b\d{1,2}\s*(?:st|nd|rd|th)\s*season\b/gi, '')
      .replace(/\bseason\s*\d{1,2}\b/gi, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (clean.length < 4) return;
    var k = clean.toLowerCase();
    if (seen[k]) return;
    seen[k] = true;
    terms.push(clean);
  };

  var all = meta.baseTitles.slice(0, 2).concat(meta.seasonTitles.slice(0, 1));
  for (var i = 0; i < all.length; i++) {
    add(all[i]);
    var colonIdx = all[i].indexOf(':');
    if (colonIdx > 4) add(all[i].slice(0, colonIdx));
  }
  return terms.slice(0, 3);
}

function searchCategories(term) {
  var k = term.toLowerCase();
  if (_catCache[k]) return Promise.resolve(_catCache[k]);
  var url = WP_BASE + '/categories?search=' + encodeURIComponent(term) + '&per_page=30&_fields=id,name,slug,count';
  return fetchWpJson(url).then(function (arr) {
    var out = Array.isArray(arr) ? arr : [];
    _catCache[k] = out;
    return out;
  });
}

function scoreCategory(cat, meta, mediaType, seasonNum) {
  if (!cat || !cat.id || !cat.count) return -999;
  var segments = decodeHtml(cat.name || '').split('|');
  var baseNorms = {};
  var seasonNorms = {};
  var i, parsed;

  for (i = 0; i < meta.baseTitles.length; i++) {
    parsed = parseSeasonSegment(meta.baseTitles[i]);
    if (parsed.baseNorm) baseNorms[parsed.baseNorm] = true;
    if (parsed.fullNorm) baseNorms[parsed.fullNorm] = true;
    var cIdx = meta.baseTitles[i].indexOf(':');
    if (cIdx > 4) {
      var shortB = normalizeTitle(meta.baseTitles[i].slice(0, cIdx));
      if (shortB.length >= 5) baseNorms[shortB] = true;
    }
  }
  for (i = 0; i < meta.seasonTitles.length; i++) {
    parsed = parseSeasonSegment(meta.seasonTitles[i]);
    if (parsed.fullNorm && !baseNorms[parsed.fullNorm] && (parsed.season === null || parsed.season === seasonNum)) {
      seasonNorms[parsed.fullNorm] = true;
    }
    if (parsed.baseNorm && parsed.season === null && !baseNorms[parsed.baseNorm]) {
      seasonNorms[parsed.baseNorm] = true;
    }
  }

  var best = -999;
  for (i = 0; i < segments.length; i++) {
    var seg = parseSeasonSegment(segments[i]);
    if (!seg.fullNorm) continue;
    var catSeason = seg.season === null ? 1 : seg.season;
    var score = 0;

    if (seasonNum > 1 && seasonNorms[seg.fullNorm]) {
      score = 100;
    } else if (baseNorms[seg.baseNorm]) {
      score = 80;
    } else if (seasonNorms[seg.baseNorm] && catSeason === seasonNum) {
      score = 85;
    } else {
      var baseKeys = Object.keys(baseNorms);
      for (var j = 0; j < baseKeys.length; j++) {
        var bk = baseKeys[j];
        if (bk.length >= 5 && seg.baseNorm.indexOf(bk) === 0 && seg.baseNorm.length <= bk.length + 14) {
          score = Math.max(score, 60);
        }
      }
    }

    if (score === 0) continue;

    if (mediaType === 'movie') {
      if (seg.isSpecial) score += 10;
      else if (seg.season !== null) score -= 40;
    } else {
      if (seg.isSpecial) score -= 25;
      if (seg.season !== null && seg.season !== seasonNum) score -= 60;
      else if (seasonNum > 1 && seasonNorms[seg.fullNorm]) score += 5;
      else if (catSeason === seasonNum) score += 15;
      else score -= 50;
    }

    if (score > best) best = score;
  }
  return best;
}

function findBestCategories(meta, mediaType, seasonNum) {
  var terms = buildSearchTerms(meta);
  if (!terms.length) return Promise.resolve([]);
  return Promise.all(terms.map(function (t) {
    return searchCategories(t).catch(function (err) {
      if (err && (err.code === 'GEO_BLOCKED' || err.code === 'CF_CHALLENGE')) throw err;
      return [];
    });
  })).then(function (lists) {
    var byId = {};
    for (var i = 0; i < lists.length; i++) {
      var arr = lists[i] || [];
      for (var j = 0; j < arr.length; j++) {
        if (arr[j] && arr[j].id && !byId[arr[j].id]) byId[arr[j].id] = arr[j];
      }
    }
    var scored = [];
    var ids = Object.keys(byId);
    for (var k = 0; k < ids.length; k++) {
      var cat = byId[ids[k]];
      var sc = scoreCategory(cat, meta, mediaType, seasonNum);
      if (sc >= 65) scored.push({ cat: cat, score: sc });
    }
    scored.sort(function (a, b) { return b.score - a.score; });
    return scored.slice(0, 2).map(function (x) { return x.cat; });
  });
}

function parseEpisodeNumber(text) {
  var s = decodeHtml(text || '').replace(/\s+/g, ' ').trim();
  if (!s) return null;
  var m = s.match(/(?:episodul|episode|\bep)\s*\.?\s*[-_ ]*0*(\d{1,4})(?!\d)/i)
       || s.match(/episodul-0*(\d{1,4})(?!\d)/i);
  if (m) return parseInt(m[1], 10);
  var tagRe = /\s*(?:\(|\[)?(?:final|end|ro[- ]?sub|sub(?:titrat)?(?:\s+in\s+romana)?|hd|fhd|blu-?ray|bd|v\d+)(?:\)|\])?\s*$/i;
  var stripped = s.replace(tagRe, '').replace(tagRe, '').trim();
  var m2 = stripped.match(/(?:\s[-\u2013\u2014]|[:#])\s*0*(\d{1,4})(?:\s*[-\u2013\u2014]\s*\d{1,4})?$/);
  if (m2) {
    var n2 = parseInt(m2[1], 10);
    if (n2 >= 1 && n2 <= 1899) return n2;
  }
  var m3 = s.match(/\s[-\u2013\u2014]\s*0*(\d{1,4})\s*[-\u2013\u2014]\s+/);
  if (m3) {
    var n3 = parseInt(m3[1], 10);
    if (n3 >= 1 && n3 <= 1899) return n3;
  }
  if (/^[a-z0-9-]+$/i.test(s)) {
    var slug = s.replace(/-(?:ro-?sub|subtitrat(?:-in-romana)?|final|end|hd|fhd|bd|v\d+)$/i, '').replace(/-(?:ro-?sub|final|end)$/i, '');
    var m4 = slug.match(/(?:^|-)([a-z0-9]+)-0*(\d{1,4})$/i);
    if (m4) {
      var prev = m4[1].toLowerCase();
      var badPrev = /^(?:season|sezon|sezonul|part|partea|cour|vol|volum|volumul|movie|film|ova|ona|special|arc|capitol|capitolul|chapter|s|p)$/;
      var n4 = parseInt(m4[2], 10);
      if (!badPrev.test(prev) && n4 >= 1 && n4 <= 1899) return n4;
    }
  }
  return null;
}

function fetchCategoryPosts(catId, searchSuffix) {
  var key = catId + '|' + (searchSuffix || 'all');
  if (_postCache[key]) return Promise.resolve(_postCache[key]);
  var url = WP_BASE + '/posts?categories=' + encodeURIComponent(catId) +
    '&_fields=id,slug,title,link&per_page=' + (searchSuffix ? '40&search=' + encodeURIComponent(searchSuffix) : '100');
  return fetchWpJson(url).then(function (arr) {
    var out = Array.isArray(arr) ? arr : [];
    _postCache[key] = out;
    return out;
  });
}

function pickPostForEpisode(posts, targetEp, mediaType, catCount, seasonNum, isFullList) {
  if (!posts || !posts.length) return null;
  if (mediaType === 'movie') {
    for (var i = 0; i < posts.length; i++) {
      var t = decodeHtml((posts[i].title && posts[i].title.rendered) || '');
      if (/\b(movie|film)\b/i.test(t) || parseEpisodeNumber(t) === 1) return posts[i];
    }
    return catCount === 1 ? posts[0] : null;
  }
  var exact = null;
  var fallback = null;
  var byEp = {};
  var minEp = null;
  for (var j = 0; j < posts.length; j++) {
    var p = posts[j];
    var title = decodeHtml((p.title && p.title.rendered) || '');
    var ep = parseEpisodeNumber(title);
    if (ep === null) ep = parseEpisodeNumber(p.slug || '');
    if (ep === null) continue;
    var isRange = /(?:episodul|episode|ep)\s*\.?\s*0*\d+\s*[-\u2013\u2014]\s*0*\d+/i.test(title)
               || /(?:\s[-\u2013\u2014]|[:#])\s*0*\d+\s*[-\u2013\u2014]\s*0*\d+\s*$/i.test(title);
    if (ep >= 1 && (minEp === null || ep < minEp)) minEp = ep;
    if (!isRange && !byEp[ep]) byEp[ep] = p;
    if (ep !== targetEp) continue;
    if (!isRange && !exact) exact = p;
    else if (!fallback) fallback = p;
  }
  if (exact || fallback) return exact || fallback;
  if (isFullList && seasonNum > 1 && minEp !== null && minEp >= 6 && targetEp < minEp) {
    var shifted = minEp + (targetEp - 1);
    if (byEp[shifted]) return byEp[shifted];
  }
  return null;
}

function findEpisodePost(cat, targetEp, mediaType, seasonNum) {
  var pad = targetEp < 10 ? ('0' + targetEp) : String(targetEp);
  var firstReq = (cat.count && cat.count <= 100)
    ? fetchCategoryPosts(cat.id, '')
    : fetchCategoryPosts(cat.id, pad);

  return firstReq.then(function (posts) {
    var hit = pickPostForEpisode(posts, targetEp, mediaType, cat.count, seasonNum, !!(cat.count && cat.count <= 100));
    if (hit || (cat.count && cat.count <= 100)) return hit;
    return fetchCategoryPosts(cat.id, String(targetEp)).then(function (posts2) {
      return pickPostForEpisode(posts2, targetEp, mediaType, cat.count);
    });
  });
}

function extractMirrors(html) {
  if (isGeoBlocked(html)) {
    throw makeErr('GEO_BLOCKED', 'Manga-Kids geo-blocked: enable a Romanian VPN and retry.');
  }
  var mirrors = [];
  var seen = {};
  var add = function (rawUrl, rawLabel) {
    var url = absUrl(rawUrl, SITE_BASE);
    if (!url) return;
    var key = url.replace(/^http:\/\//i, 'https://').replace(/\/\/www\./i, '//').replace(/\.html$/i, '').replace(/\/+$/, '').toLowerCase();
    if (seen[key]) return;
    var label = String(rawLabel || '').trim().toLowerCase();
    var kind = null;
    if (/mp4upload/.test(label) || /mp4upload\.com/i.test(url)) {
      if (!/\/embed-/i.test(url)) return;
      kind = 'mp4upload';
    } else if (/sendvid/.test(label) || /sendvid\./i.test(url)) {
      kind = 'sendvid';
    } else if (/vidhide/.test(label) || /vidhide|callistanise|earnvids|smoothpre|movearnpre|dhtpre/i.test(url)) {
      kind = 'vidhide';
    }
    if (!kind) return;
    seen[key] = true;
    mirrors.push({ kind: kind, url: url });
  };

  var src = String(html || '');
  var re = /insertIframe\(\s*['"]([^'"]+)['"]\s*\)[^>]*>\s*([^<]*)/gi;
  var m;
  while ((m = re.exec(src)) !== null) add(m[1], m[2]);
  var auto = src.match(/theURLFromAutoSources\s*=\s*['"]([^'"]+)['"]/i);
  if (auto && auto[1]) add(auto[1], '');
  var mp4Re = /https?:\/\/(?:www\.)?mp4upload\.com\/embed-[a-z0-9]+(?:\.html)?/gi;
  var mm;
  while ((mm = mp4Re.exec(src)) !== null) add(mm[0], 'mp4upload');
  var svRe = /https?:\/\/(?:www\.)?sendvid\.com\/(?:embed\/)?([a-z0-9_-]+)/gi;
  var svSkip = /^(?:upload|video|static|images|assets|js|css|login|register|signup|faq|terms|dmca|privacy|contact|about|api)$/i;
  var sm;
  while ((sm = svRe.exec(src)) !== null) {
    if (sm[1] && !svSkip.test(sm[1])) {
      var svUrl = /\/embed\//i.test(sm[0]) ? sm[0] : 'https://sendvid.com/embed/' + sm[1];
      add(svUrl, 'sendvid');
    }
  }
  var vhRe = /https?:\/\/(?:[a-z0-9-]+\.)?(?:vidhide[a-z0-9-]*|callistanise|earnvids|smoothpre|movearnpre|dhtpre)\.[a-z.]+\/(?:embed|e|v|f|d)\/[a-z0-9_-]+/gi;
  var vm;
  while ((vm = vhRe.exec(src)) !== null) add(vm[0], 'vidhide');
  var order = { mp4upload: 0, sendvid: 1, vidhide: 2 };
  mirrors.sort(function (a, b) {
    return (order[a.kind] !== undefined ? order[a.kind] : 9) - (order[b.kind] !== undefined ? order[b.kind] : 9);
  });
  return mirrors;
}

function readJsStr(s, start) {
  var out = '', i = start;
  while (i < s.length) {
    var c = s.charAt(i);
    if (c === '\\' && i + 1 < s.length) { out += s.charAt(i + 1); i += 2; continue; }
    if (c === "'") return { val: out, end: i + 1 };
    out += c; i += 1;
  }
  return null;
}

function unpackPacker(html) {
  var src = String(html || ''), res = [], idx = 0;
  while (idx < src.length) {
    var st = src.indexOf('eval(function(p,a,c,k,e,', idx);
    if (st === -1) break;
    var sp = src.indexOf(".split('|')", st);
    if (sp === -1 || sp - st > 60000) { idx = st + 24; continue; }
    var ag = src.indexOf("}('", st);
    if (ag === -1 || ag > sp) { idx = st + 24; continue; }
    var p = readJsStr(src, ag + 3);
    if (!p) { idx = st + 24; continue; }
    var tm = src.slice(p.end, sp).match(/^\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*'([\s\S]*)'$/);
    if (!tm) { idx = st + 24; continue; }
    var a = parseInt(tm[1], 10);
    var words = tm[3].replace(/\\(['"\\])/g, '$1').split('|');
    var enc = (function (b) {
      return function rec(c) {
        return (c < b ? '' : rec(Math.floor(c / b))) + ((c = c % b) > 35 ? String.fromCharCode(c + 29) : c.toString(36));
      };
    })(a);
    var dict = {};
    for (var i = 0; i < words.length; i++) if (words[i]) dict[enc(i)] = words[i];
    res.push(p.val.replace(/\b\w+\b/g, function (w) {
      return Object.prototype.hasOwnProperty.call(dict, w) ? dict[w] : w;
    }));
    idx = sp + 11;
  }
  return res;
}

function resolveSendvid(embedUrl, metaLabel) {
  return httpGet(embedUrl, {
    headers: { 'User-Agent': UA, 'Referer': SITE_BASE + '/' }
  }, 4500).then(function (res) {
    if (!res.ok) return [];
    var h = res.text;
    if (/temporarily unavailable|has been removed|video not found|file was deleted/i.test(h)) return [];
    var m = h.match(/<source[^>]+src=["']([^"']+\.mp4[^"']*)["']/i)
         || h.match(/video_source\s*=\s*["']([^"']+)["']/i)
         || h.match(/(https?:\/\/[^"' <>]+\.mp4[^"' <>]*)/i);
    if (!m || !m[1]) return [];
    var mp4 = absUrl(m[1], getOrigin(res.url || embedUrl));
    if (!mp4) return [];
    return [{
      name: 'Manga-Kids • Sendvid',
      title: 'Sendvid (MP4) • ' + metaLabel + ' • RoSub',
      url: mp4,
      quality: 'Auto',
      type: 'mp4',
      headers: {
        'User-Agent': UA,
        'Referer': 'https://sendvid.com/'
      }
    }];
  }).catch(function () { return []; });
}

function resolveVidhide(embedUrl, metaLabel) {
  return httpGet(embedUrl, {
    headers: { 'User-Agent': UA, 'Referer': SITE_BASE + '/' }
  }, 4500).then(function (res) {
    if (!res.ok) return [];
    var origin = getOrigin(res.url || embedUrl);
    var blocks = unpackPacker(res.text);
    blocks.push(res.text);
    var streams = [];
    var seen = {};
    var headers = {
      'User-Agent': UA,
      'Referer': origin ? (origin + '/') : embedUrl,
      'Origin': origin || ''
    };
    if (!headers.Origin) delete headers.Origin;

    var addStream = function (rawUrl, label) {
      var u = absUrl(rawUrl, origin);
      if (!u || seen[u] || !/^https?:\/\//i.test(u)) return;
      seen[u] = true;
      streams.push({
        name: 'Manga-Kids • VidHide',
        title: 'VidHide (' + label + ') • ' + metaLabel + ' • RoSub',
        url: u,
        quality: 'Auto',
        type: 'hls',
        headers: headers
      });
    };

    for (var i = 0; i < blocks.length; i++) {
      var txt = blocks[i];
      var lm = txt.match(/var\s+links\s*=\s*(\{[^}]*\})/i);
      if (lm && lm[1]) {
        var links = null;
        try { links = JSON.parse(lm[1]); } catch (_) {}
        if (links) {
          if (links.hls4) addStream(links.hls4, 'HLS4');
          if (links.hls3) addStream(links.hls3, 'HLS3');
          if (links.hls2) addStream(links.hls2, 'HLS2');
        } else {
          ['hls4', 'hls3', 'hls2'].forEach(function (k) {
            var km = lm[1].match(new RegExp('"' + k + '"\\s*:\\s*"([^"]+)"', 'i'));
            if (km && km[1]) addStream(km[1], k.toUpperCase());
          });
        }
      }
      var fm = txt.match(/["']?(?:file|src)["']?\s*:\s*["']([^"']+\.m3u8[^"']*)["']/i);
      if (fm && fm[1]) addStream(fm[1], 'HLS');
    }
    return streams;
  }).catch(function () { return []; });
}

function resolveMp4upload(embedUrl, metaLabel) {
  var u = String(embedUrl || '').replace(/^http:\/\//i, 'https://');
  if (!/\/embed-/i.test(u)) return Promise.resolve([]);
  return httpGet(u, { headers: { 'User-Agent': UA, 'Referer': SITE_BASE + '/' } }, 4500).then(function (res) {
    if (!res.ok || !res.text) return [];
    var html = res.text;
    if (/video removed|file was deleted|<title>\s*video removed/i.test(html)) return [];
    var m = html.match(/https?:\/\/[a-z0-9.-]*mp4upload\.com(?::\d+)?\/d\/[^\s"'<>\\]+\.mp4[^\s"'<>\\]*/i);
    if (!m) m = html.match(/src\s*:\s*['"](https?:\/\/[^'"]+\.mp4[^'"]*)['"]/i);
    if (!m) return [];
    var mp4Url = decodeHtml(m[1] || m[0]).trim();
    if (!mp4Url) return [];
    return [{
      name: 'Manga-Kids • MP4Upload',
      title: 'MP4Upload (MP4)' + (metaLabel ? ' • ' + metaLabel : ''),
      url: mp4Url,
      quality: 'Auto',
      type: 'mp4',
      headers: { 'User-Agent': UA, 'Referer': 'https://www.mp4upload.com/' }
    }];
  }).catch(function () { return []; });
}

var META_CACHE = {};
var CAT_CACHE = {};
var META_TTL_MS = 30 * 60 * 1000;
var CAT_TTL_MS = 15 * 60 * 1000;

function getCached(cache, key, ttlMs) {
  var hit = cache[key];
  return (hit && Date.now() - hit.ts < ttlMs) ? hit.val : undefined;
}

function setCached(cache, key, val) {
  var keys = Object.keys(cache);
  if (keys.length >= 30) delete cache[keys[0]];
  cache[key] = { ts: Date.now(), val: val };
  return val;
}

function classifyErr(err) {
  var code = String((err && err.code) || '').toUpperCase();
  var msg = String((err && err.message) || err || '').toLowerCase();
  if (code === 'GEO_BLOCKED' || /geo[- ]?block|romanian vpn/.test(msg)) return 'VPN';
  if (code === 'CF_BLOCKED' || /cloudflare|challenge/.test(msg)) return 'CF';
  if (code === 'TIMEOUT' || /timed out|fetch failed|network|econn|enotfound|http 403|http 451/.test(msg)) return 'VPN';
  return 'EMPTY';
}

function makeInfoCard(reason) {
  if (reason === 'VPN') {
    return {
      name: '🔒 Romanian VPN required',
      title: '🔒 Romanian VPN required — enable RO VPN and retry',
      url: SITE_BASE + '/',
      quality: 'Enable RO VPN & retry'
    };
  }
  if (reason === 'CF') {
    return {
      name: '🛡️ Blocked by Cloudflare',
      title: '🛡️ Manga-Kids returned a Cloudflare challenge — retry shortly',
      url: SITE_BASE + '/',
      quality: 'Retry in a moment'
    };
  }
  return {
    name: '❌ No streams found',
    title: '❌ No streams found on Manga-Kids — check episode or RO VPN',
    url: SITE_BASE + '/',
    quality: 'Not found (or check RO VPN)'
  };
}

function fetchPostFullHtml(postUrl, deadlineTs) {
  var epMs = clampBudget(deadlineTs, 4500);
  if (epMs < 400) return Promise.resolve({ html: '', fromApi: false });
  return httpGet(postUrl, { headers: { 'User-Agent': UA, 'Referer': SITE_BASE + '/' } }, epMs).then(function (res) {
    checkSiteBlock(res);
    if (!res.ok) return { html: '', fromApi: false };
    return { html: res.text || '', fromApi: false };
  });
}

function fetchPostHtmlFast(postUrl, postId, deadlineTs) {
  if (postId) {
    var apiMs = clampBudget(deadlineTs, 3500);
    if (apiMs >= 400) {
      var apiUrl = SITE_BASE + '/wp-json/wp/v2/posts/' + encodeURIComponent(String(postId)) + '?_fields=content';
      return httpGet(apiUrl, { headers: { 'User-Agent': UA, 'Referer': SITE_BASE + '/' } }, apiMs).then(function (res) {
        checkSiteBlock(res);
        if (res.ok && res.text) {
          try {
            var j = JSON.parse(res.text);
            var rendered = j && j.content && j.content.rendered;
            if (rendered && typeof rendered === 'string' && rendered.replace(/\s+/g, '').length > 40) return { html: rendered, fromApi: true };
          } catch (e) {}
        }
        return fetchPostFullHtml(postUrl, deadlineTs);
      }).catch(function (err) {
        if (err && (err.code === 'GEO_BLOCKED' || err.code === 'CF_BLOCKED')) throw err;
        return fetchPostFullHtml(postUrl, deadlineTs);
      });
    }
  }
  return fetchPostFullHtml(postUrl, deadlineTs);
}

function resolveMirrorsFromHtml(html, metaLabel, deadlineTs) {
  var mirrors = extractMirrors(html);
  if (!mirrors.length) return Promise.resolve([]);
  var mMs = clampBudget(deadlineTs, 4000);
  if (mMs < 400) return Promise.resolve([]);
  return new Promise(function (resolve) {
    var out = [], seen = {}, left = mirrors.length, done = false, vidhideKept = false, graceTimer = null;
    var finish = function () {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (graceTimer) clearTimeout(graceTimer);
      var rank = function (item) {
        var t = String((item && item.title) || '').toLowerCase();
        if (t.indexOf('mp4upload') !== -1) return 0;
        if (item && item.type === 'mp4') return 1;
        return 2;
      };
      out.sort(function (a, b) { return rank(a) - rank(b); });
      resolve(out);
    };
    var timer = setTimeout(finish, mMs);
    mirrors.forEach(function (mr) {
      var p = mr.kind === 'mp4upload' ? resolveMp4upload(mr.url, metaLabel)
            : mr.kind === 'sendvid' ? resolveSendvid(mr.url, metaLabel)
            : mr.kind === 'vidhide' ? resolveVidhide(mr.url, metaLabel)
            : Promise.resolve([]);
      p.then(function (g) {
        var list = g || [];
        if (mr.kind === 'vidhide') {
          if (vidhideKept) return;
          list = list.slice(0, 1);
          if (list.length) vidhideKept = true;
        }
        var added = 0;
        for (var k = 0; k < list.length; k++) {
          if (list[k] && list[k].url && !seen[list[k].url]) {
            seen[list[k].url] = true;
            out.push(list[k]);
            added++;
          }
        }
        if (mr.kind === 'mp4upload' && added > 0 && !graceTimer && !done) {
          graceTimer = setTimeout(finish, 400);
        }
      }).catch(function () {}).then(function () { if (--left <= 0) finish(); });
    });
  });
}

function resolvePostStreams(postUrl, metaLabel, deadlineTs, postId) {
  return fetchPostHtmlFast(postUrl, postId, deadlineTs).then(function (got) {
    if (!got || !got.html) return [];
    return resolveMirrorsFromHtml(got.html, metaLabel, deadlineTs).then(function (streams) {
      if (streams.length || !got.fromApi || clampBudget(deadlineTs, 4000) < 900) return streams;
      return fetchPostFullHtml(postUrl, deadlineTs).then(function (full) {
        return (full && full.html) ? resolveMirrorsFromHtml(full.html, metaLabel, deadlineTs) : [];
      });
    });
  });
}

function getStreams(tmdbId, mediaType, seasonNum, episodeNum) {
  var id = String(tmdbId || '').trim();
  if (!id) return Promise.resolve([makeInfoCard('EMPTY')]);
  var type = String(mediaType || 'tv').toLowerCase() === 'movie' ? 'movie' : 'tv';
  var season = Math.max(1, parseInt(seasonNum, 10) || 1);
  var ep = Math.max(1, parseInt(episodeNum, 10) || 1);
  var softDeadline = Date.now() + HARD_BUDGET_MS - 1000;

  return new Promise(function (resolve) {
    var done = false;
    var lastErr = null;
    var finish = function (val) { if (done) return; done = true; clearTimeout(guard); resolve(val && val.length ? val : [makeInfoCard(lastErr ? classifyErr(lastErr) : 'EMPTY')]); };
    var guard = setTimeout(function () {
      console.warn('[Manga-Kids] Budget exceeded (' + HARD_BUDGET_MS + 'ms)');
      if (!lastErr) lastErr = makeErr('TIMEOUT', 'Timed out');
      finish([makeInfoCard('VPN')]);
    }, HARD_BUDGET_MS);

    var metaKey = id + ':' + type + ':' + season;
    var cachedMeta = getCached(META_CACHE, metaKey, META_TTL_MS);
    var metaP = cachedMeta ? Promise.resolve(cachedMeta) : resolveMetadata(id, type, season).then(function (m) {
      return m ? setCached(META_CACHE, metaKey, m) : null;
    });

    metaP.then(function (meta) {
      if (!meta || done) return [];
      var catKey = (meta.displayTitle || '') + ':' + type + ':' + season + ':' + id;
      var cachedCats = getCached(CAT_CACHE, catKey, CAT_TTL_MS);
      var catsP = cachedCats ? Promise.resolve(cachedCats) : findBestCategories(meta, type, season).then(function (c) {
        return (c && c.length) ? setCached(CAT_CACHE, catKey, c) : [];
      });
      return catsP.then(function (cats) {
        if (!cats.length || done) return [];
        var tryCat = function (idx) {
          if (idx >= cats.length || done || Date.now() >= softDeadline - 400) return Promise.resolve([]);
          return findEpisodePost(cats[idx], ep, type, season).then(function (post) {
            if (!post || !post.link || done) return tryCat(idx + 1);
            var label = type === 'movie' ? (meta.displayTitle || 'Movie')
              : ((meta.displayTitle || 'Anime') + ' • S' + (season < 10 ? '0' + season : season) + 'E' + (ep < 10 ? '0' + ep : ep));
            return resolvePostStreams(post.link, label, softDeadline, post.id).then(function (streams) {
              return streams.length ? streams : tryCat(idx + 1);
            }).catch(function (err) {
              lastErr = err;
              return tryCat(idx + 1);
            });
          }).catch(function (err) {
            lastErr = err;
            return tryCat(idx + 1);
          });
        };
        return tryCat(0);
      });
    }).then(finish).catch(function (err) {
      lastErr = err;
      console.warn('[Manga-Kids] ' + ((err && err.message) || err));
      finish([]);
    });
  });
}

if (typeof globalThis !== 'undefined') globalThis.getStreams = getStreams;
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    getStreams: getStreams,
    extractMirrors: extractMirrors,
    unpackPacker: unpackPacker,
    parseEpisodeNumber: parseEpisodeNumber,
    resolvePostStreams: resolvePostStreams,
    isGeoBlocked: isGeoBlocked
  };
}
