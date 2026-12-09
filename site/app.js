/* 我们的足迹 —— 前端解密 + 星空地图
 * 数据（data.enc）用口令在浏览器内解密，密钥不离开本机。 */
(function () {
  'use strict';

  /* ---------------- 工具 ---------------- */
  var $ = function (s) { return document.querySelector(s); };
  var esc = function (s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };
  var b64ToBytes = function (b64) {
    var bin = atob(b64), u8 = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    return u8;
  };
  var clamp = function (n, a, b) { return Math.max(a, Math.min(b, n)); };
  var DAY = 86400000;

  /* ---------------- WGS84 -> GCJ-02（高德底图需要） ---------------- */
  var PI = Math.PI, A = 6378245.0, EE = 0.00669342162296594323;
  function outOfChina(lat, lng) {
    return lng < 72.004 || lng > 137.8347 || lat < 0.8293 || lat > 55.8271;
  }
  function tLat(x, y) {
    var r = -100 + 2 * x + 3 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
    r += ((20 * Math.sin(6 * x * PI) + 20 * Math.sin(2 * x * PI)) * 2) / 3;
    r += ((20 * Math.sin(y * PI) + 40 * Math.sin((y / 3) * PI)) * 2) / 3;
    r += ((160 * Math.sin((y / 12) * PI) + 320 * Math.sin((y * PI) / 30)) * 2) / 3;
    return r;
  }
  function tLng(x, y) {
    var r = 300 + x + 2 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
    r += ((20 * Math.sin(6 * x * PI) + 20 * Math.sin(2 * x * PI)) * 2) / 3;
    r += ((20 * Math.sin(x * PI) + 40 * Math.sin((x / 3) * PI)) * 2) / 3;
    r += ((150 * Math.sin((x / 12) * PI) + 300 * Math.sin((x / 30) * PI)) * 2) / 3;
    return r;
  }
  function wgs2gcj(lat, lng) {
    if (outOfChina(lat, lng)) return [lat, lng];
    var dLat = tLat(lng - 105, lat - 35), dLng = tLng(lng - 105, lat - 35);
    var rad = (lat / 180) * PI, magic = Math.sin(rad);
    magic = 1 - EE * magic * magic;
    var sq = Math.sqrt(magic);
    dLat = (dLat * 180) / (((A * (1 - EE)) / (magic * sq)) * PI);
    dLng = (dLng * 180) / ((A / sq) * Math.cos(rad) * PI);
    return [lat + dLat, lng + dLng];
  }

  /* ---------------- 解密 ---------------- */
  var KEY = null;
  function deriveKey(password, salt, iter) {
    return crypto.subtle
      .importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey'])
      .then(function (km) {
        return crypto.subtle.deriveKey(
          { name: 'PBKDF2', salt: salt, iterations: iter, hash: 'SHA-256' },
          km,
          { name: 'AES-GCM', length: 256 },
          false,
          ['decrypt']
        );
      });
  }
  function decryptBuf(env) {
    return crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: b64ToBytes(env.iv) },
      KEY,
      b64ToBytes(env.ct)
    );
  }

  /* ---------------- 状态 ---------------- */
  var DATA = null, FPS = [], T0 = null, unlocked = false;
  var map, tiles, markerLayer, lineLayer, index;
  var markersById = {}, pendingId = null;
  var activeTags = {}, showLine = true, baseMode = 'map';
  var blobUrls = [];

  /* ---------------- 解锁 ---------------- */
  $('#lockForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var pw = $('#pw').value;
    var btn = $('#unlockBtn'), msg = $('#lockMsg');
    if (!crypto.subtle) {
      msg.textContent = '当前环境不支持 Web Crypto，请用 https 或 localhost 打开。';
      return;
    }
    btn.disabled = true;
    msg.textContent = '解锁中…';
    fetch('data.enc', { cache: 'no-store' })
      .then(function (r) {
        if (!r.ok) throw new Error('no-data');
        return r.json();
      })
      .then(function (env) {
        return deriveKey(pw, b64ToBytes(env.salt), env.iter).then(function (k) {
          KEY = k;
          return decryptBuf(env);
        });
      })
      .then(function (buf) {
        return JSON.parse(new TextDecoder().decode(buf));
      })
      .then(function (data) {
        DATA = data;
        unlocked = true;
        start();
      })
      .catch(function (err) {
        console.error(err);
        KEY = null;
        if (unlocked) {
          msg.textContent = '数据已解锁，但页面初始化失败：' + (err && err.message ? err.message : err);
        } else {
          msg.textContent = err && err.message === 'no-data'
            ? '找不到 data.enc，请先运行加密脚本。'
            : '口令不对，解不开。';
        }
        btn.disabled = false;
        var card = $('.lock-card');
        card.classList.remove('shake');
        void card.offsetWidth;
        card.classList.add('shake');
        $('#pw').select();
      });
  });

  /* ---------------- 启动 ---------------- */
  function start() {
    T0 = (DATA.meta && DATA.meta.togetherSince) || null;
    FPS = (DATA.footprints || []).map(function (fp) {
      var g = wgs2gcj(fp.lat, fp.lng);
      var o = Object.assign({}, fp);
      o.dlat = g[0];
      o.dlng = g[1];
      o.importance = clamp(Number(fp.importance) || 3, 1, 5);
      return o;
    }).sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; });

    var title = (DATA.meta && DATA.meta.title) || '我们的足迹';
    document.title = title;
    $('#title').textContent = title;
    if (DATA.meta && DATA.meta.sample) $('#sampleBanner').hidden = false;

    var cities = {}, n = 0;
    FPS.forEach(function (f) { cities[f.city] = 1; n++; });
    var stats = n + ' 个瞬间 · ' + Object.keys(cities).length + ' 座城市';
    if (T0) stats += ' · 在一起第 ' + dayIndex(todayStr()) + ' 天';
    $('#stats').textContent = stats;

    $('#lock').hidden = true;
    $('#app').hidden = false;

    initMap();
    renderTags();
    rebuild();
    renderTimeline();

    $('#sideToggle').addEventListener('click', function () {
      $('#side').classList.toggle('open');
    });
    $('#lineBtn').addEventListener('click', function () {
      showLine = !showLine;
      this.classList.toggle('on', showLine);
      renderLine();
    });
    $('#lockBtn').addEventListener('click', function () { location.reload(); });
    Array.prototype.forEach.call(document.querySelectorAll('.seg-btn'), function (b) {
      b.addEventListener('click', function () { setBase(b.dataset.base); });
    });
  }

  function todayStr() {
    var d = new Date();
    return d.getFullYear() + '-' +
      String(d.getMonth() + 1).padStart(2, '0') + '-' +
      String(d.getDate()).padStart(2, '0');
  }
  function dayIndex(dateStr) {
    if (!T0) return 1;
    var a = new Date(T0 + 'T00:00:00'), b = new Date(dateStr + 'T00:00:00');
    return Math.floor((b - a) / DAY) + 1;
  }

  /* ---------------- 地图 ---------------- */
  var AMAP = 'https://webrd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=7&x={x}&y={y}&z={z}';
  var STAR_PATH = 'M12 2l2.9 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77 5.82 21.02 7 14.14 2 9.27l7.1-1.01z';

  function initMap() {
    map = L.map('map', {
      zoomControl: false,
      worldCopyJump: true,
      minZoom: 2,
      maxZoom: 18
    });
    L.control.zoom({ position: 'bottomleft' }).addTo(map);
    tiles = L.tileLayer(AMAP, {
      subdomains: ['1', '2', '3', '4'],
      maxZoom: 18,
      className: 'tiles-dark',
      attribution: '&copy; 高德地图'
    }).addTo(map);

    markerLayer = L.layerGroup().addTo(map);
    lineLayer = L.layerGroup().addTo(map);

    document.getElementById('map').style.backgroundImage = 'url(' + starfield() + ')';

    map.on('moveend', function () {
      render();
      if (pendingId) {
        var m = markersById[pendingId];
        pendingId = null;
        if (m) m.openPopup();
      }
    });
    map.on('popupclose', function () { highlightItem(null); revokePhotos(); });
    map.on('popupopen', function () { revokePhotos(); });

    var pts = FPS.map(function (f) { return [f.dlat, f.dlng]; });
    if (pts.length === 1) map.setView(pts[0], 12);
    else if (pts.length) map.fitBounds(L.latLngBounds(pts), { padding: [70, 70], maxZoom: 12 });
    else map.setView([30, 110], 4);
  }

  function starfield() {
    var c = document.createElement('canvas');
    c.width = 512; c.height = 512;
    var g = c.getContext('2d');
    g.fillStyle = '#060912';
    g.fillRect(0, 0, 512, 512);
    for (var i = 0; i < 260; i++) {
      var r = Math.random() < 0.9 ? 0.6 : 1.2;
      g.fillStyle = 'rgba(255,255,255,' + (0.15 + Math.random() * 0.5).toFixed(2) + ')';
      g.beginPath();
      g.arc(Math.random() * 512, Math.random() * 512, r, 0, 2 * Math.PI);
      g.fill();
    }
    return c.toDataURL('image/png');
  }

  function setBase(mode) {
    baseMode = mode;
    if (mode === 'star') map.removeLayer(tiles);
    else tiles.addTo(map);
    Array.prototype.forEach.call(document.querySelectorAll('.seg-btn'), function (b) {
      b.classList.toggle('on', b.dataset.base === mode);
    });
  }

  /* ---------------- 渲染 ---------------- */
  function visible() {
    var keys = Object.keys(activeTags).filter(function (k) { return activeTags[k]; });
    if (!keys.length) return FPS;
    return FPS.filter(function (f) {
      return (f.tags || []).some(function (t) { return activeTags[t]; });
    });
  }

  function rebuild() {
    index = new Supercluster({
      radius: 70,
      maxZoom: 9,
      map: function (p) { return { cities: [p.city] }; },
      reduce: function (acc, p) { acc.cities = acc.cities.concat(p.cities); }
    });
    index.load(visible().map(function (f) {
      return {
        type: 'Feature',
        properties: f,
        geometry: { type: 'Point', coordinates: [f.dlng, f.dlat] }
      };
    }));
    render();
    renderLine();
  }

  function starIcon(fp) {
    var size = 14 + fp.importance * 4;
    var op = (0.55 + fp.importance * 0.09).toFixed(2);
    var phase = fp.id.charCodeAt(fp.id.length - 1) % 4;
    return L.divIcon({
      className: 'star d' + phase,
      html: '<svg viewBox="0 0 24 24" width="' + size + '" height="' + size + '">' +
        '<path d="' + STAR_PATH + '" fill="#ffd76a" fill-opacity="' + op + '"/></svg>',
      iconSize: [size, size],
      iconAnchor: [size / 2, size / 2],
      popupAnchor: [0, -size / 2]
    });
  }

  function clusterIcon(n) {
    var size = Math.round(22 + Math.min(26, Math.sqrt(n) * 6));
    return {
      size: size,
      icon: L.divIcon({
        className: 'star d0',
        html: '<svg viewBox="0 0 24 24" width="' + size + '" height="' + size + '">' +
          '<path d="' + STAR_PATH + '" fill="#ffd76a"/></svg>' +
          '<span class="star-count">' + n + '</span>',
        iconSize: [size, size],
        iconAnchor: [size / 2, size / 2]
      })
    };
  }

  function render() {
    if (!index) return;
    markerLayer.clearLayers();
    markersById = {};
    var z = Math.floor(map.getZoom());
    index.getClusters([-180, -85, 180, 85], z).forEach(function (f) {
      var lng = f.geometry.coordinates[0], lat = f.geometry.coordinates[1];
      var p = f.properties;
      if (p.cluster) {
        var ci = clusterIcon(p.point_count);
        var m = L.marker([lat, lng], { icon: ci.icon, zIndexOffset: 500 });
        var cities = [];
        (p.cities || []).forEach(function (c) { if (cities.indexOf(c) < 0) cities.push(c); });
        var label = cities.length === 1
          ? cities[0] + ' · ' + p.point_count + ' 个瞬间'
          : cities.length + ' 个城市 · ' + p.point_count + ' 个瞬间';
        m.bindTooltip(label, { className: 'fp-tip', direction: 'top', offset: [0, -ci.size / 2] });
        m.on('click', function () {
          var nz = index.getClusterExpansionZoom(p.cluster_id);
          map.flyTo([lat, lng], Math.min(nz, 16), { duration: 0.9 });
        });
        m.addTo(markerLayer);
      } else {
        var mk = L.marker([lat, lng], { icon: starIcon(p), zIndexOffset: p.importance * 10 });
        mk.bindPopup(popupHtml(p), { maxWidth: 300, autoPanPadding: [30, 30] });
        mk.on('popupopen', function () { highlightItem(p.id); loadPhotos(p); });
        mk.addTo(markerLayer);
        markersById[p.id] = mk;
      }
    });
  }

  function renderLine() {
    lineLayer.clearLayers();
    if (!showLine) return;
    var pts = visible().map(function (f) { return [f.dlat, f.dlng]; });
    if (pts.length < 2) return;
    L.polyline(pts, {
      color: 'rgba(255,215,106,0.42)',
      weight: 1.2,
      dashArray: '2 8',
      interactive: false
    }).addTo(lineLayer);
  }

  function popupHtml(fp) {
    var tags = (fp.tags || []).map(function (t) { return '<span>' + esc(t) + '</span>'; }).join('');
    var photos = (fp.photos && fp.photos.length)
      ? '<div class="pop-photos" id="popPhotos"><span class="loading">照片解密中…</span></div>'
      : '';
    return '<div class="pop">' +
      '<div class="pop-date">' + esc(fp.date) + (T0 ? ' · 在一起第 ' + dayIndex(fp.date) + ' 天' : '') + '</div>' +
      '<div class="pop-title">' + esc(fp.title) + '</div>' +
      '<div class="pop-place">' + esc(fp.city) + ' · ' + esc(fp.place) + '</div>' +
      (fp.desc ? '<p class="pop-desc">' + esc(fp.desc) + '</p>' : '') +
      (tags ? '<div class="pop-tags">' + tags + '</div>' : '') +
      photos +
      '</div>';
  }

  /* ---------------- 照片 ---------------- */
  function mimeOf(name) {
    var ext = name.split('.').pop().toLowerCase();
    return { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif' }[ext] || 'image/jpeg';
  }
  function revokePhotos() {
    blobUrls.forEach(function (u) { URL.revokeObjectURL(u); });
    blobUrls = [];
  }
  function loadPhotos(fp) {
    var box = document.getElementById('popPhotos');
    if (!box || !fp.photos || !fp.photos.length) return;
    Promise.all(fp.photos.map(function (name) {
      return fetch('photos/' + encodeURIComponent(name) + '.enc', { cache: 'no-store' })
        .then(function (r) { if (!r.ok) throw new Error('404'); return r.json(); })
        .then(function (env) { return decryptBuf(env); })
        .then(function (buf) {
          var u = URL.createObjectURL(new Blob([buf], { type: mimeOf(name) }));
          blobUrls.push(u);
          return u;
        })
        .catch(function () { return null; });
    })).then(function (urls) {
      if (!document.body.contains(box)) { revokePhotos(); return; }
      box.innerHTML = '';
      urls.filter(Boolean).forEach(function (u) {
        var img = new Image();
        img.src = u;
        img.alt = fp.title || '';
        img.onclick = function () { lightbox(u); };
        box.appendChild(img);
      });
    });
  }
  function lightbox(url) {
    var el = document.createElement('div');
    el.className = 'lightbox';
    el.innerHTML = '<img src="' + url + '" alt="">';
    el.onclick = function () { el.remove(); };
    document.body.appendChild(el);
  }

  /* ---------------- 标签筛选 ---------------- */
  function renderTags() {
    var set = {};
    FPS.forEach(function (f) { (f.tags || []).forEach(function (t) { set[t] = 1; }); });
    var box = $('#tags');
    box.innerHTML = '';
    Object.keys(set).sort().forEach(function (t) {
      var b = document.createElement('button');
      b.className = 'tag';
      b.textContent = t;
      b.addEventListener('click', function () {
        activeTags[t] = !activeTags[t];
        b.classList.toggle('on', !!activeTags[t]);
        rebuild();
        renderTimeline();
      });
      box.appendChild(b);
    });
  }

  /* ---------------- 时间轴 ---------------- */
  function renderTimeline() {
    var list = visible();
    var html = '', lastYear = '';
    list.forEach(function (f) {
      var y = f.date.slice(0, 4);
      if (y !== lastYear) { html += '<div class="year">' + y + '</div>'; lastYear = y; }
      html += '<button class="item" data-id="' + esc(f.id) + '">' +
        '<div class="item-date"><span class="dot"></span>' + esc(f.date) + '</div>' +
        '<div class="item-title">' + esc(f.title) + '</div>' +
        '<div class="item-place">' + esc(f.city) + ' · ' + esc(f.place) + '</div>' +
        '</button>';
    });
    if (!list.length) html = '<div class="year">没有符合条件的足迹</div>';
    var box = $('#timeline');
    box.innerHTML = html;
    box.onclick = function (e) {
      var btn = e.target.closest('.item');
      if (btn) focusPoint(btn.dataset.id);
    };
  }

  function highlightItem(id) {
    Array.prototype.forEach.call(document.querySelectorAll('.item'), function (el) {
      el.classList.toggle('active', el.dataset.id === id);
    });
  }

  function focusPoint(id) {
    var fp = FPS.filter(function (f) { return f.id === id; })[0];
    if (!fp) return;
    $('#side').classList.remove('open');
    pendingId = id;
    map.flyTo([fp.dlat, fp.dlng], Math.max(map.getZoom(), 13), { duration: 0.9 });
    setTimeout(function () {
      if (pendingId !== id) return;
      pendingId = null;
      var m = markersById[id];
      if (m) m.openPopup();
    }, 1500);
  }
})();
