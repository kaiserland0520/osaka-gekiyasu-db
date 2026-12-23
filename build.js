/**
 * build.js
 *
 * 使い方:
 *   node build.js
 *
 * 動作:
 *   1. data.csv を読み込む
 *   2. shops/template.html をテンプレートとして読み込む
 *   3. content/{id}.json があれば固有コンテンツ(トピックス・注文例・写真等)を差し込む
 *   4. shops/{id}.html として出力する
 *
 * ディレクトリ構成(前提):
 *   project/
 *   ├── build.js
 *   ├── data.csv
 *   ├── index.html
 *   ├── style.css
 *   ├── app.js
 *   ├── sidebar.js
 *   ├── content/           ← 店舗ごとの固有コンテンツ(JSONファイル)
 *   │   ├── 001.json
 *   │   ├── 002.json
 *   │   └── ...
 *   └── shops/
 *       ├── template.html  ← 編集用テンプレート
 *       ├── 001.html       ← ビルド生成物
 *       └── ...
 */

const fs   = require('fs');
const path = require('path');
const { escapeHtml, parseCSVLine, AREA_SLUGS, AREA_PAGE_MIN } = require('./utils.js');

// ─── パス設定 ────────────────────────────────────────────────
const CSV_PATH      = path.join(__dirname, 'data.csv');
const TEMPLATE_PATH = path.join(__dirname, 'shops', 'template.html');
const CONTENT_DIR   = path.join(__dirname, 'content');
const OUTPUT_DIR    = path.join(__dirname, 'shops');
const AREA_DIR      = path.join(__dirname, 'area');       // エリア別ページの出力先
const INDEX_PATH    = path.join(__dirname, 'index.html'); // 全店舗リンク一覧を差し込むトップページ

// shop.id はファイル名・パスの一部として使うため、英数字・ハイフン・アンダースコアのみ許可する
const SAFE_ID_RE = /^[A-Za-z0-9_-]+$/;

// href / iframe src に埋め込むURLのスキームを検証する。
// javascript: / vbscript: / data: などの危険なスキームは無効化する(app.js の safeUrl と同等)。
function safeUrl(url) {
    if (!url) return '';
    if (/^\s*(javascript|vbscript|data):/i.test(url)) return '';
    return url;
}

// ─── サイト公開URL・SEO用ファイル ─────────────────────────────
// sitemap.xml / robots.txt に使う本番の公開URL(末尾スラッシュなし)。CNAME と一致させること。
const SITE_URL     = 'https://osaka-gekiyasu-db.com';
const SITEMAP_PATH = path.join(__dirname, 'sitemap.xml');
const ROBOTS_PATH  = path.join(__dirname, 'robots.txt');

// クローラーが辿るべき固定ページ(トップページ + ガイド類)
const STATIC_PAGES = [
    '',                    // トップページ (= SITE_URL/)
    'guide/about.html',
    'guide/howto.html',
    'guide/tips.html',
    'guide/contact.html',
];

// "2026/07/04" → "2026-07-04"(sitemap の lastmod 用 W3C日付)。不正な値は空文字。
function toIsoDate(s) {
    const m = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec((s || '').trim());
    if (!m) return '';
    const pad = n => String(n).padStart(2, '0');
    return `${m[1]}-${pad(m[2])}-${pad(m[3])}`;
}

// sitemap.xml を生成する。shopEntries / areaEntries = [{ url, lastmod }]
function writeSitemap(shopEntries, areaEntries = []) {
    // 全ページの最終更新日の最大値をトップ・ガイドの lastmod に使う
    const latest = shopEntries
        .map(e => e.lastmod)
        .filter(Boolean)
        .sort()
        .pop() || '';

    const urlTag = (loc, lastmod) =>
        `  <url>\n    <loc>${loc}</loc>${lastmod ? `\n    <lastmod>${lastmod}</lastmod>` : ''}\n  </url>`;

    const staticUrls = STATIC_PAGES.map(p => urlTag(`${SITE_URL}/${p}`, latest));
    const areaUrls   = areaEntries.map(e => urlTag(`${SITE_URL}/${e.url}`, e.lastmod));
    const shopUrls   = shopEntries.map(e => urlTag(`${SITE_URL}/${e.url}`, e.lastmod));

    const xml =
        `<?xml version="1.0" encoding="UTF-8"?>\n` +
        `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
        [...staticUrls, ...areaUrls, ...shopUrls].join('\n') +
        `\n</urlset>\n`;

    fs.writeFileSync(SITEMAP_PATH, xml, 'utf-8');
    console.log(`[OK] sitemap.xml(${STATIC_PAGES.length + areaEntries.length + shopEntries.length}URL)`);
}

// robots.txt を生成する(全許可 + 編集用テンプレートの除外 + sitemap の場所を明示)
function writeRobots() {
    const txt = `User-agent: *\nAllow: /\nDisallow: /shops/template.html\n\nSitemap: ${SITE_URL}/sitemap.xml\n`;
    fs.writeFileSync(ROBOTS_PATH, txt, 'utf-8');
    console.log('[OK] robots.txt');
}

// ─── CSVパーサー ─────────────────────────────────────────────

function parseCSV(text) {
    const lines = text.trim().split('\n');
    const headers = parseCSVLine(lines[0]);
    return lines.slice(1).map(line => {
        const values = parseCSVLine(line);
        const obj = {};
        headers.forEach((h, i) => { obj[h.trim()] = (values[i] || '').trim(); });
        return obj;
    });
}

// ─── コンテンツHTMLビルダー ───────────────────────────────────

/** 店舗リンクテーブルを生成 */
function buildLinksTable(links) {
    if (!links) {
        return `<p class="placeholder-text">公式ホームページ・SNSの掲載はありません</p>`;
    }
    const hp        = safeUrl(links.hp);
    const instagram = safeUrl(links.instagram);
    const twitter   = safeUrl(links.twitter);
    const rows = [
        hp        ? `                        <tr><th>公式HP</th><td><a href="${escapeHtml(hp)}" target="_blank" rel="noopener noreferrer">公式サイト</a></td></tr>` : '',
        instagram ? `                        <tr><th>Instagram</th><td><a href="${escapeHtml(instagram)}" target="_blank" rel="noopener noreferrer">公式Instagram</a></td></tr>` : '',
        twitter   ? `                        <tr><th>X(Twitter)</th><td><a href="${escapeHtml(twitter)}" target="_blank" rel="noopener noreferrer">公式X(Twitter)</a></td></tr>` : '',
    ].filter(Boolean).join('\n');

    if (!rows) return `<p class="placeholder-text">公式ホームページ・SNSの掲載はありません</p>`;
    return `<table class="shop-info-table">\n                        <tbody>\n${rows}\n                        </tbody>\n                    </table>`;
}

/** 閉店時の案内バナーを生成 */
function buildClosedNotice(status) {
    if (status !== '閉店') return '';
    return `<div class="closed-notice"><i class="mdi mdi-store-off-outline"></i> この店舗は閉店しました。掲載内容は営業当時の情報です。</div>`;
}

/** Google MapのiframeのsrcからGPS座標を抽出する(pbパラメータの !2d{経度}!3d{緯度} 形式)。取得できなければ null */
function extractGeoFromMapSrc(mapSrc) {
    if (!mapSrc) return null;
    const m = /!2d(-?[\d.]+)!3d(-?[\d.]+)/.exec(mapSrc);
    if (!m) return null;
    return {
        '@type': 'GeoCoordinates',
        latitude:  parseFloat(m[2]),
        longitude: parseFloat(m[1]),
    };
}

/** 店舗ページ用の構造化データ(JSON-LD)を生成する。
 *  掲載済みの情報(店名・エリア・予算・地図座標)のみを使い、評価やレビュー・営業時間など
 *  当サイトが保持していない情報は出力しない(Googleの構造化データガイドライン違反を避けるため)。
 *  閉店した店舗は営業中の飲食店として誤解を招くため出力しない。 */
function buildStructuredData(shop, content) {
    if (shop.status === '閉店') return '';

    const areaParts = shop.area.split('/');
    const addressLocality = areaParts.length > 1 ? areaParts[1] : areaParts[0];

    const data = {
        '@context': 'https://schema.org',
        '@type': 'Restaurant',
        name: shop.name,
        image: `${SITE_URL}/images/${shop.img}`,
        url: `${SITE_URL}/${shop.url}`,
        description: shop.subtitle,
        servesCuisine: 'Japanese',
        priceRange: shop.budget,
        address: {
            '@type': 'PostalAddress',
            addressLocality,
            addressCountry: 'JP',
        },
    };

    const geo = extractGeoFromMapSrc(content && content.mapSrc);
    if (geo) data.geo = geo;

    // </script> によるタグの早期終了を防ぐため "<" をエスケープする
    const json = JSON.stringify(data, null, 2).replace(/</g, '\\u003c');
    return `<script type="application/ld+json">\n${json}\n    </script>`;
}

/** 前後の店舗ページへのナビゲーションボタンを生成。shop が null の場合(先頭/末尾)は空文字を返す */
function buildShopNavLink(shop, direction) {
    if (!shop) return '';
    const dirHtml = direction === 'prev'
        ? `<i class="mdi mdi-chevron-left"></i>前の店舗`
        : `次の店舗<i class="mdi mdi-chevron-right"></i>`;
    return `<a href="${escapeHtml(shop.id)}.html" class="page-btn shop-pager-btn shop-pager-${direction}" title="${escapeHtml(shop.name)}">` +
           `<span class="shop-pager-dir">${dirHtml}</span>` +
           `<span class="shop-pager-name">${escapeHtml(shop.name)}</span>` +
           `</a>`;
}

/** Google Mapのiframeを生成 */
function buildMap(mapSrc) {
    const src = safeUrl(mapSrc);
    if (!src) {
        return `<p class="placeholder-text">準備中</p>`;
    }
    return `<iframe src="${escapeHtml(src)}" width="100%" height="300" class="map-iframe" allowfullscreen="" loading="lazy" title="店舗の地図"></iframe>`;
}


/** トピックスのul>liを生成。各項目は { text, strike } 形式(旧形式の文字列も許容)。
 *  strike が true の項目は、情報が古くなったが削除はしない意図で取り消し線表示にする。 */
function buildTopics(topics) {
    if (!topics || topics.length === 0) {
        return `<p class="placeholder-text">準備中</p>`;
    }
    const items = topics.map(t => {
        const item = typeof t === 'string' ? { text: t, strike: false } : t;
        const cls  = item.strike ? ' class="topic-strike"' : '';
        return `                    <li${cls}>${escapeHtml(item.text)}</li>`;
    }).join('\n');
    return `<ul>\n${items}\n                    </ul>`;
}

/** 注文例のリストを生成 */
/** 注文例1件分(合計金額欄)のテキストを生成。金額・人数・注釈をまとめて1行にする */
function buildOrderTotalText(order) {
    let text = escapeHtml(order.amount || '');
    if (order.persons) text += `(${escapeHtml(order.persons)})`;
    if (order.note)    text += `　※${escapeHtml(order.note)}`;
    return text;
}

/** 注文例1件分(明細行)のHTMLを生成。各アイテムは { name, price, qty, note } の構造化データ */
function buildOrderItemRows(items) {
    return (items || []).map(item => {
        const name     = escapeHtml(item.name || '');
        const price    = escapeHtml(item.price || '');
        const qtyCell  = escapeHtml(item.qty || '1');
        const noteHtml = item.note ? `<br><span class="order-note">※${escapeHtml(item.note)}</span>` : '';
        return `                        <tr><td class="order-name">${name}${noteHtml}</td><td class="order-price">${price}</td><td class="order-qty">${qtyCell}</td></tr>`;
    }).join('\n');
}

function buildOrders(orders) {
    if (!orders || orders.length === 0) {
        return `<p class="placeholder-text">準備中</p>`;
    }
    const blocks = orders.map(order => {
        return `                    <div class="order-block">
                        <div class="order-total"><span class="price-tag">合計金額：${buildOrderTotalText(order)}</span></div>
                        <table class="order-table">
                            <thead>
                                <tr>
                                    <th class="order-name">メニュー</th>
                                    <th class="order-price">金額(円)</th>
                                    <th class="order-qty">数量</th>
                                </tr>
                            </thead>
                            <tbody>
${buildOrderItemRows(order.items)}
                            </tbody>
                        </table>
                    </div>`;
    }).join('\n');
    return blocks;
}

/** 写真リストを生成(ギャラリー形式：メイン表示エリア＋サムネイル横並び) */
function buildPhotos(photos) {
    if (!photos || photos.length === 0) {
        return `<p class="placeholder-text">準備中</p>`;
    }
    const firstPhoto = photos[0];
    const thumbs = photos.map((photo, i) => {
        const activeClass = i === 0 ? ' active' : '';
        return `                    <li class="${activeClass.trim()}" data-src="${escapeHtml(photo.src)}" data-caption="${escapeHtml(photo.caption)}">
                        <img src="${escapeHtml(photo.src)}" alt="${escapeHtml(photo.caption)}" loading="lazy">
                    </li>`;
    }).join('\n');

    return `                    <div class="photo-gallery">
                        <ul class="photo-gallery-thumbs" id="photo-thumbs">
${thumbs}
                        </ul>
                        <p class="photo-gallery-caption" id="photo-main-caption">${escapeHtml(firstPhoto.caption)}</p>
                        <div class="photo-gallery-main" id="photo-main">
                            <img src="${escapeHtml(firstPhoto.src)}" alt="${escapeHtml(firstPhoto.caption)}" id="photo-main-img">
                        </div>
                    </div>
                    <script>
                    (function() {
                        var mainImg     = document.getElementById('photo-main-img');
                        var mainCaption = document.getElementById('photo-main-caption');
                        var thumbs      = document.getElementById('photo-thumbs');
                        if (!thumbs) return;
                        thumbs.addEventListener('click', function(e) {
                            var li = e.target.closest('li[data-src]');
                            if (!li) return;
                            mainImg.src          = li.dataset.src;
                            mainImg.alt          = li.dataset.caption;
                            mainCaption.textContent = li.dataset.caption;
                            thumbs.querySelectorAll('li').forEach(function(el) { el.classList.remove('active'); });
                            li.classList.add('active');
                        });
                    })();
                    </script>`;
}

// ─── メタディスクリプション・関連店舗・エリア別ページ ─────────────

/** area("大阪/梅田")から「/」より後ろのエリア名("梅田")を返す */
function areaShortName(area) {
    const parts = (area || '').split('/');
    return parts.length > 1 ? parts.slice(1).join('/') : parts[0];
}

/** shops を area ごとにまとめる(Map: area → 店舗配列。店舗は data.csv の並び順のまま) */
function groupShopsByArea(shops) {
    const groups = new Map();
    shops.forEach(shop => {
        if (!groups.has(shop.area)) groups.set(shop.area, []);
        groups.get(shop.area).push(shop);
    });
    return groups;
}

/** エリア別ページのslug。ページを作らない(店舗数が少ない/slug未登録)場合は空文字。
 *  count は閉店を含む掲載店舗数(sidebar.js / nav.js の areaHref と同じ基準)。 */
function areaPageSlug(area, count) {
    const slug = AREA_SLUGS[areaShortName(area)];
    return (slug && count >= AREA_PAGE_MIN) ? slug : '';
}

const META_DESC_MAX = 120; // 検索結果で表示される長さの目安(これを超える分は追加しない)

function withPeriod(text) {
    const t = (text || '').trim();
    return /[。！？!?]$/.test(t) ? t : t + '。';
}

/** 店舗ごとの meta description を生成する。
 *  「【エリア】店名｜キャッチコピー。お通し・予算など。トピックス…」を META_DESC_MAX に収まる範囲で並べる。 */
function buildMetaDescription(shop, content) {
    const closed = shop.status === '閉店';
    const subtitle = (shop.subtitle || '').trim(); // 追加直後など未入力の場合は「｜」以降を付けない
    let desc = `${closed ? '【閉店】' : ''}【${shop.area}】${shop.name}${subtitle ? '｜' + withPeriod(subtitle) : '。'}`;

    const facts = [];
    if (shop.otoshi) facts.push(shop.otoshi.startsWith('お通し') ? shop.otoshi : `お通し${shop.otoshi}`);
    if (shop.budget) facts.push(`予算${shop.budget}`);
    if (shop.set && shop.set !== 'なし') facts.push(`せんべろセット${shop.set}`);
    if (shop.happyhour && shop.happyhour !== 'なし') facts.push(`ハッピーアワー${shop.happyhour}`);

    const segments = [];
    if (facts.length) segments.push(facts.join('・') + '。');
    // お通しは facts で触れているため除外。取り消し線(情報が古い)の項目も使わない
    ((content && content.topics) || [])
        .map(t => typeof t === 'string' ? { text: t, strike: false } : t)
        .filter(t => t && t.text && !t.strike && !/^お通し/.test(t.text))
        .forEach(t => segments.push(withPeriod(t.text)));

    for (const seg of segments) {
        if ((desc + seg).length <= META_DESC_MAX) desc += seg;
    }
    return desc;
}

const RELATED_MAX = 6; // 「同じエリアの他の店」に載せる最大件数

/** 店舗ページ末尾の「同じエリアの他の店」を生成する。
 *  同じエリアの営業中の店を、その店の次から順番(末尾の次は先頭)に最大 RELATED_MAX 件載せる。
 *  こうすると全店舗がほぼ同数の内部リンクを受け取れる。他に店がなければ空文字。 */
function buildRelatedShops(shop, allShops) {
    const pool = allShops.filter(s => s.area === shop.area && (s.status !== '閉店' || s.id === shop.id));
    const idx  = pool.findIndex(s => s.id === shop.id);
    const others = [];
    for (let k = 1; k < pool.length && others.length < RELATED_MAX; k++) {
        others.push(pool[(idx + k) % pool.length]);
    }
    if (others.length === 0) return '';

    const total = allShops.filter(s => s.area === shop.area).length;
    const slug  = areaPageSlug(shop.area, total);
    const items = others.map(s =>
        `                        <li><a href="${escapeHtml(s.id)}.html">` +
        `<span class="related-shop-name">【${escapeHtml(s.area)}】${escapeHtml(s.name)}</span>` +
        `<span class="related-shop-sub">${escapeHtml(s.subtitle)}</span></a></li>`
    ).join('\n');
    const more = slug
        ? `\n                    <p class="related-shops-more"><a href="../area/${slug}.html">${escapeHtml(areaShortName(shop.area))}の激安居酒屋をすべて見る(${total}店)</a></p>`
        : '';

    return `                <section class="related-shops">
                    <h2 class="section-heading">同じエリアの他の店</h2>
                    <ul class="related-shops-list">
${items}
                    </ul>${more}
                </section>
`;
}

/** エリア別ページ用の店舗カード(トップページ app.js のカードと同じ見た目。area/ 配下なので ../ 基準) */
function buildStaticShopCard(shop) {
    const isClosed = shop.status === '閉店';
    const href = '../' + (safeUrl(shop.url) || `shops/${shop.id}.html`);
    const tags = (shop.tags || '').split(' ').filter(Boolean)
        .map(t => `<span class="tag">${escapeHtml(t)}</span>`).join(' ');
    return `                    <div class="shop-card${isClosed ? ' shop-card-closed' : ''}">
                        <div class="shop-card-main">
                            <div class="shop-image">
                                <a href="${escapeHtml(href)}"><img src="../images/${escapeHtml(shop.img)}" alt="${escapeHtml(shop.name)}" loading="lazy"></a>
                            </div>
                            <div class="shop-details">
                                ${isClosed ? '<span class="closed-badge"><i class="mdi mdi-store-off-outline"></i> 閉店しました</span>' : ''}
                                <a href="${escapeHtml(href)}" class="shop-title">【${escapeHtml(shop.area)}】${escapeHtml(shop.name)}</a>
                                <div class="shop-subtitle">${escapeHtml(shop.subtitle)}</div>
                                <div class="price-grid">
                                    <div class="price-item"><span class="label"><i class="mdi mdi-silverware-variant"></i> お通し</span>${escapeHtml(shop.otoshi)}</div>
                                    <div class="price-item"><span class="label"><i class="mdi mdi-clock-fast"></i> ハッピーアワー</span>${escapeHtml(shop.happyhour)}</div>
                                    <div class="price-item"><span class="label"><i class="mdi mdi-food-fork-drink"></i> せんべろセット</span>${escapeHtml(shop.set)}</div>
                                    <div class="price-item"><span class="label"><i class="mdi mdi-currency-jpy"></i> 予算</span>${escapeHtml(shop.budget)}</div>
                                    <div class="price-item"><span class="label"><i class="mdi mdi-account-group"></i> 推奨人数</span>${escapeHtml(shop.persons)}</div>
                                    <div class="price-item"><span class="label"><i class="mdi mdi-smoking"></i> 喫煙</span>${escapeHtml(shop.smoke)}</div>
                                </div>
                            </div>
                        </div>
                        <div class="shop-card-footer">
                            <div class="tags-container">${tags}</div>
                            <div class="dates">
                                <span>最終訪問日：${escapeHtml(shop.visitDate)}</span>
                                <span>最終更新日：${escapeHtml(shop.updateDate)}</span>
                            </div>
                        </div>
                    </div>`;
}

/** エリア内の営業中店舗の傾向を、データから文章にする(例: 「お通しなしの店は10店、…」)。該当0件の項目は省く */
function buildAreaStats(openShops) {
    const hasTag = (s, t) => (s.tags || '').split(' ').includes(t);
    const items = [
        [openShops.filter(s => hasTag(s, 'お通しなし')).length,                    'お通しなしの店'],
        [openShops.filter(s => s.set && s.set !== 'なし').length,                  'せんべろセットがある店'],
        [openShops.filter(s => s.happyhour && s.happyhour !== 'なし').length,      'ハッピーアワーがある店'],
        [openShops.filter(s => hasTag(s, '立ち飲み')).length,                      '立ち飲みの店'],
        [openShops.filter(s => hasTag(s, '朝飲み') || hasTag(s, '昼飲み')).length, '昼から飲める店'],
    ].filter(([n]) => n > 0);
    return items.map(([n, label]) => `${label}は${n}店`).join('、');
}

/** エリア別ページ(area/{slug}.html)を1枚分生成する。otherAreas = [{ slug, short, total }](他のエリアページへのリンク用) */
function buildAreaPage(area, areaShops, slug, otherAreas, allShops) {
    const short     = areaShortName(area);
    const openShops = areaShops.filter(s => s.status !== '閉店');
    const closedShops = areaShops.filter(s => s.status === '閉店');
    const stats     = buildAreaStats(openShops);
    const pageUrl   = `${SITE_URL}/area/${slug}.html`;
    const title     = `${short}の激安居酒屋・せんべろ・立ち飲み一覧(${openShops.length}店) - 大阪激安居酒屋データベース`;
    const desc      = `${short}エリアで実際に訪問した激安居酒屋・コスパの良い居酒屋${openShops.length}店を掲載。${stats ? stats + '。' : ''}注文例・料金・写真つきで紹介しています。`;
    const intro     = `${short}エリアで実際に訪問した激安居酒屋・コストパフォーマンスに優れた居酒屋を${openShops.length}店掲載しています(最終更新順)。` +
                      (stats ? `${stats}です。` : '') +
                      `各店の注文例・料金・写真は、店名のリンクから確認できます。`;

    const cards = openShops.map(buildStaticShopCard).join('\n');
    const closedBlock = closedShops.length === 0 ? '' : `
                <h2 class="section-heading">閉店した店舗</h2>
                <div class="shop-list area-closed-list">
${closedShops.map(buildStaticShopCard).join('\n')}
                </div>
`;
    const others = otherAreas.filter(o => o.slug !== slug);
    const otherBlock = others.length === 0 ? '' : `
                <h2 class="section-heading">他のエリアから探す</h2>
                <ul class="area-page-links">
${others.map(o => `                    <li><a href="${o.slug}.html">${escapeHtml(o.short)}(${o.total}店)</a></li>`).join('\n')}
                </ul>
`;

    return `<!DOCTYPE html>
<html lang="ja">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>${escapeHtml(title)}</title>

    <!-- OGP(SNSシェア・SEO用) -->
    <meta property="og:title" content="${escapeHtml(title)}">
    <meta property="og:description" content="${escapeHtml(desc)}">
    <meta property="og:image" content="${SITE_URL}/images/ogp.jpg">
    <meta property="og:url" content="${pageUrl}">
    <meta property="og:type" content="website">
    <link rel="canonical" href="${pageUrl}">
    <meta name="description" content="${escapeHtml(desc)}">

    <link rel="icon" href="../favicon.ico">
    <link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/@mdi/font/css/materialdesignicons.min.css">
    <link rel="stylesheet" href="../style.css">
</head>
<body>
    <nav class="global-nav" id="global-nav"></nav>

    <header>
        <div class="header-content">
            <p class="site-name">
                <a href="../">
                    <img src="../header-logo.png" alt="大阪激安居酒屋データベース" class="header-logo">
                </a>
            </p>
            <p class="site-desc">大阪を中心に、ちょい飲み・ハッピーアワーやせんべろセットが充実した激安居酒屋・コストパフォーマンスに優れた居酒屋をまとめています</p>
        </div>
    </header>

    <main class="container">
        <div class="layout-wrapper">
            <section class="main-content">
                <p class="breadcrumb"><a href="../">トップ</a> &rsaquo; ${escapeHtml(short)}</p>
                <h1>${escapeHtml(short)}の激安居酒屋・せんべろ・立ち飲み一覧</h1>
                <p class="area-intro">${escapeHtml(intro)}</p>

                <div class="shop-list">
${cards}
                </div>
${closedBlock}
${buildStaticShopIndexSection(allShops, '../')}
${otherBlock}
                <div class="back-link-wrapper">
                    <a href="../" class="page-btn">トップページへ戻る</a>
                </div>
            </section>

            <!-- サイドバー(sidebar.jsにより自動生成) -->
            <aside class="sidebar" id="common-sidebar"></aside>
        </div>
    </main>

    <footer>
        <p>&copy; 2026 大阪激安居酒屋データベース</p>
    </footer>

    <script src="../utils.js"></script>
    <script src="../sidebar.js"></script>
    <script src="../nav.js"></script>
</body>
</html>
`;
}

/** エリア別ページを生成し、sitemap 用のエントリを返す。店舗数が AREA_PAGE_MIN 以上かつ slug 登録済みのエリアが対象 */
function writeAreaPages(shops) {
    const groups  = groupShopsByArea(shops);
    const targets = [];
    groups.forEach((areaShops, area) => {
        const slug = areaPageSlug(area, areaShops.length);
        if (slug) {
            targets.push({ area, areaShops, slug });
        } else if (areaShops.length >= AREA_PAGE_MIN) {
            console.error(`[WARN] エリア「${areaShortName(area)}」は${areaShops.length}店ありますが、utils.js の AREA_SLUGS に登録がないためエリア別ページを作成しません`);
        }
    });
    if (targets.length === 0) return [];

    if (!fs.existsSync(AREA_DIR)) fs.mkdirSync(AREA_DIR, { recursive: true });
    const otherAreas = targets
        .map(t => ({ slug: t.slug, short: areaShortName(t.area), total: t.areaShops.length }))
        .sort((a, b) => b.total - a.total);

    return targets.map(({ area, areaShops, slug }) => {
        fs.writeFileSync(path.join(AREA_DIR, `${slug}.html`), buildAreaPage(area, areaShops, slug, otherAreas, shops), 'utf-8');
        console.log(`[OK] area/${slug}.html(${areaShops.length}店)`);
        const lastmod = areaShops.map(s => toIsoDate(s.updateDate)).filter(Boolean).sort().pop() || '';
        return { url: `area/${slug}.html`, lastmod };
    });
}

// トップページ(index.html)の STATIC_SHOP_INDEX_START 〜 END の間に差し込む。
// 店舗一覧は app.js が JavaScript で描画するため、検索エンジンが全店舗ページを辿れるよう静的なリンク一覧を別途用意する。
const STATIC_INDEX_START = '<!-- STATIC_SHOP_INDEX_START -->';
const STATIC_INDEX_END   = '<!-- STATIC_SHOP_INDEX_END -->';

/** 全店舗のエリア別リンク一覧(section)。base = このページからサイトルートへの相対パス(トップは ''、area/ 配下は '../') */
function buildStaticShopIndexSection(shops, base) {
    const groups = groupShopsByArea(shops);
    // 店舗数の多いエリア順(同数は data.csv での登場順)
    const areas = [...groups.keys()].sort((a, b) => groups.get(b).length - groups.get(a).length);
    const blocks = areas.map(area => {
        const areaShops = groups.get(area);
        const slug  = areaPageSlug(area, areaShops.length);
        const label = `${escapeHtml(area)}(${areaShops.length}店)`;
        const head  = slug ? `<a href="${base}area/${slug}.html">${label}</a>` : label;
        const items = areaShops.map(s => {
            const href = base + (safeUrl(s.url) || `shops/${s.id}.html`);
            return `                        <li><a href="${escapeHtml(href)}">${escapeHtml(s.name)}</a>${s.status === '閉店' ? '(閉店)' : ''}</li>`;
        }).join('\n');
        return `                    <div class="static-shop-index-group">
                        <h3>${head}</h3>
                        <ul>
${items}
                        </ul>
                    </div>`;
    }).join('\n');

    return `                <section class="static-shop-index" id="all-shops">
                    <h2 class="section-heading">エリア別 掲載店舗一覧(全${shops.length}店)</h2>
                    <p class="static-shop-index-lead">掲載している全店舗を、エリアごとに一覧できます。</p>
${blocks}
                </section>`;
}

function buildStaticShopIndex(shops) {
    return `${STATIC_INDEX_START}
${buildStaticShopIndexSection(shops, '')}
                ${STATIC_INDEX_END}`;
}

function writeStaticShopIndex(shops) {
    if (!fs.existsSync(INDEX_PATH)) return;
    const html  = fs.readFileSync(INDEX_PATH, 'utf-8');
    const start = html.indexOf(STATIC_INDEX_START);
    const end   = html.indexOf(STATIC_INDEX_END);
    if (start === -1 || end === -1 || end < start) {
        console.error(`[WARN] index.html に ${STATIC_INDEX_START} 〜 ${STATIC_INDEX_END} が見つからないため、全店舗リンク一覧を更新しませんでした`);
        return;
    }
    const next = html.slice(0, start) + buildStaticShopIndex(shops) + html.slice(end + STATIC_INDEX_END.length);
    if (next !== html) fs.writeFileSync(INDEX_PATH, next, 'utf-8');
    console.log('[OK] index.html(全店舗リンク一覧)');
}

// ─── テンプレート置換 ─────────────────────────────────────────
function render(template, shop, content, prevShop, nextShop, allShops) {
    const fullName  = `【${shop.area}】${shop.name}`;
    // area は "地方/エリア" の2階層を想定。3階層以上は地方名(先頭)を除いた残りを連結する。
    const areaParts = shop.area.split('/');
    const areaShort  = areaParts.length > 1 ? areaParts.slice(1).join('/') : areaParts[0];

    // CSVから埋め込む値
    const replacements = {
        '{{ID}}':          escapeHtml(shop.id),
        '{{FULL_NAME}}':   escapeHtml(fullName),
        '{{AREA}}':        escapeHtml(shop.area),
        '{{AREA_SHORT}}':  escapeHtml(areaShort),
        '{{NAME}}':        escapeHtml(shop.name),
        '{{SUBTITLE}}':    escapeHtml(shop.subtitle),
        '{{OTOSHI}}':      escapeHtml(shop.otoshi),
        '{{HAPPYHOUR}}':   escapeHtml(shop.happyhour),
        '{{SET}}':         escapeHtml(shop.set),
        '{{BUDGET}}':      escapeHtml(shop.budget),
        '{{PERSONS}}':     escapeHtml(shop.persons),
        '{{SMOKE}}':       escapeHtml(shop.smoke),
        '{{VISIT_DATE}}':  escapeHtml(shop.visitDate),
        '{{UPDATE_DATE}}': escapeHtml(shop.updateDate),
        '{{IMG}}':         escapeHtml(shop.img),
        '{{URL}}':         escapeHtml(shop.url),
        '{{META_DESCRIPTION}}': escapeHtml(buildMetaDescription(shop, content)),
        '{{RELATED_SHOPS}}': buildRelatedShops(shop, allShops),
        '{{STATUS_BANNER}}': buildClosedNotice(shop.status),
        '{{STRUCTURED_DATA}}': buildStructuredData(shop, content),
        '{{PREV_LINK}}':   buildShopNavLink(prevShop, 'prev'),
        '{{NEXT_LINK}}':   buildShopNavLink(nextShop, 'next'),
        '{{TAGS}}':        (shop.tags || '').split(' ').filter(Boolean).map(t => `<span class="tag">${escapeHtml(t)}</span>`).join(' '),
        // JSONから埋め込む値(ファイルがなければ「準備中」)
        '{{LINKS_TABLE}}': buildLinksTable(content && content.links),
        '{{MAP}}':         buildMap(content && content.mapSrc),
        '{{TOPICS}}':      buildTopics(content && content.topics),
        '{{ORDERS}}':      buildOrders(content && content.orders),
        '{{PHOTOS}}':      buildPhotos(content && content.photos),
    };

    let html = template;
    for (const [placeholder, value] of Object.entries(replacements)) {
        html = html.split(placeholder).join(value);
    }
    return html;
}

// ─── メイン処理 ───────────────────────────────────────────────
function main() {
    if (!fs.existsSync(CSV_PATH)) {
        console.error(`[ERROR] CSVが見つかりません: ${CSV_PATH}`);
        process.exit(1);
    }
    const shops = parseCSV(fs.readFileSync(CSV_PATH, 'utf-8'));

    if (!fs.existsSync(TEMPLATE_PATH)) {
        console.error(`[ERROR] テンプレートが見つかりません: ${TEMPLATE_PATH}`);
        process.exit(1);
    }
    const template = fs.readFileSync(TEMPLATE_PATH, 'utf-8');

    if (!fs.existsSync(OUTPUT_DIR)) {
        fs.mkdirSync(OUTPUT_DIR, { recursive: true });
    }

    // id が有効な店舗のみを対象とする。data.csv の並び順 = サイト上の表示順(新着順)であり、
    // 「前の店舗」「次の店舗」ナビゲーションもこの並び順に基づく。
    const validShops = shops.filter(shop => {
        if (!shop.id) return false;
        if (!SAFE_ID_RE.test(shop.id)) {
            console.error(`[ERROR] 不正なidのためスキップします(英数字・ハイフン・アンダースコアのみ許可): "${shop.id}"`);
            return false;
        }
        return true;
    });

    let count = 0;
    const sitemapEntries = []; // sitemap.xml 用(生成に成功した店舗のみ)
    validShops.forEach((shop, i) => {
        const prevShop = i > 0 ? validShops[i - 1] : null;
        const nextShop = i < validShops.length - 1 ? validShops[i + 1] : null;

        // content/{id}.json があれば読み込む、なければ null
        const contentPath = path.join(CONTENT_DIR, `${shop.id}.json`);
        let content = null;
        if (fs.existsSync(contentPath)) {
            try {
                content = JSON.parse(fs.readFileSync(contentPath, 'utf-8'));
                console.log(`[OK] ${shop.id}.html(コンテンツあり)`);
            } catch (err) {
                console.error(`[ERROR] content/${shop.id}.json の解析に失敗しました。このファイルをスキップして「準備中」で生成します: ${err.message}`);
                content = null;
            }
        } else {
            console.log(`[--] ${shop.id}.html(content/${shop.id}.json なし → 準備中で生成)`);
        }

        const html    = render(template, shop, content, prevShop, nextShop, validShops);
        const outPath = path.join(OUTPUT_DIR, `${shop.id}.html`);
        fs.writeFileSync(outPath, html, 'utf-8');
        count++;

        // sitemap 用エントリ。url列があればそれを、無ければ shops/{id}.html を使う
        const relUrl = (shop.url && shop.url.trim()) || `shops/${shop.id}.html`;
        sitemapEntries.push({ url: relUrl, lastmod: toIsoDate(shop.updateDate) });
    });

    // SEO用ファイルを生成
    const areaEntries = writeAreaPages(validShops);
    writeStaticShopIndex(validShops);
    writeSitemap(sitemapEntries, areaEntries);
    writeRobots();

    console.log(`\n✅ ${count}件のHTMLを生成しました。`);
}

main();
