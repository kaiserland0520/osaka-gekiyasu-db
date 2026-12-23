/**
 * utils.js
 * ブラウザ(script タグ)・Node.js(require)の両方から使える共通ユーティリティ。
 * app.js / build.js / nav.js / sidebar.js で共有する。
 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        Object.assign(root, factory());
    }
})(typeof window !== 'undefined' ? window : globalThis, function () {

    function escapeHtml(str) {
        return String(str == null ? '' : str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    // data.csv の取得結果をキャッシュし、同一ページ内での重複リクエストを防ぐ。
    // app.js / nav.js / sidebar.js は同じページで個別に data.csv を必要とするため、
    // ここに集約して通信を1回にまとめる(相対パスの表記ゆれは絶対URLに正規化してキーにする)。
    var _csvFetchCache = {};
    function fetchCsvText(path) {
        var key = new URL(path, location.href).href;
        if (!_csvFetchCache[key]) {
            _csvFetchCache[key] = fetch(path).then(function (res) {
                if (!res.ok) throw new Error('CSVの取得に失敗しました: ' + path);
                return res.text();
            });
        }
        return _csvFetchCache[key];
    }

    // RFC4180準拠の簡易CSV行パーサ(クォート内のカンマ・エスケープされた"を正しく扱う)
    function parseCSVLine(line) {
        const result = [];
        let cur = '';
        let inQuotes = false;
        for (let i = 0; i < line.length; i++) {
            const c = line[i];
            if (inQuotes) {
                if (c === '"') {
                    if (line[i + 1] === '"') { cur += '"'; i++; }
                    else { inQuotes = false; }
                } else {
                    cur += c;
                }
            } else {
                if (c === '"') inQuotes = true;
                else if (c === ',') { result.push(cur); cur = ''; }
                else cur += c;
            }
        }
        result.push(cur);
        return result;
    }

    // ─── エリア別ページ(area/{slug}.html)の設定 ───────────────────
    // build.js(ページ生成)と sidebar.js / nav.js(リンク生成)で共有する。
    // キーは data.csv の area 列の「/」より後ろのエリア名。新しいエリアでページを作りたい場合はここに追加する。
    // 未登録のエリアはページを作らず、従来どおり「?area=」での絞り込みリンクになる。
    var AREA_SLUGS = {
        '梅田': 'umeda',
        '京橋': 'kyobashi',
        '天王寺': 'tennoji',
        '十三': 'juso',
        '天満': 'tenma',
        '蒲生四丁目': 'gamo4chome',
        '鴫野': 'shigino',
        '淡路': 'awaji',
        '大正': 'taisho',
        '江坂': 'esaka',
        '茨木': 'ibaraki',
        '松原': 'matsubara',
        '西中島南方': 'nishinakajima-minamikata',
        '博多': 'hakata',
        'すすきの': 'susukino',
        '旭川': 'asahikawa',
        '岡山': 'okayama',
        '溜池山王': 'tameike-sanno',
        '蒲田': 'kamata',
        '西院': 'saiin',
        '三条大宮': 'sanjo-omiya',
        '四条烏丸': 'shijo-karasuma',
        '野毛': 'noge',
        '西大路御池': 'nishioji-oike',
        '四条河原町': 'shijo-kawaramachi',
        '京都': 'kyoto',
    };
    // 掲載店舗がこの件数以上のエリアだけ、エリア別ページを作る(1店のエリアでもページを作る)
    var AREA_PAGE_MIN = 1;

    // エリアへのリンク先。ページがあるエリアは area/{slug}.html、無ければ従来の ?area= 絞り込み
    function areaHref(base, area, count) {
        var slug = AREA_SLUGS[area];
        if (slug && count >= AREA_PAGE_MIN) return base + 'area/' + slug + '.html';
        return base + '?area=' + encodeURIComponent(area);
    }

    // 「エリアから探す」の地方の並び。大阪を常に先頭にし、それ以外は data.csv の登場順のまま
    function orderRegions(regions) {
        return regions.slice().sort(function (a, b) { return (b === '大阪') - (a === '大阪'); });
    }

    return { escapeHtml, parseCSVLine, fetchCsvText, AREA_SLUGS, AREA_PAGE_MIN, areaHref, orderRegions };
});
