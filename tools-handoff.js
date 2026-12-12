/* =========================================================
   おしベル公式サイト 便利ツール間ファイル受け渡し（Ver 1.0）
   音鉄スペクトラムプレイヤー (spectrum.html) と
   おしベルカッター サイト版 (cutter.html) の双方向連携用。

   同一オリジン内の IndexedDB に Blob を一時保存して渡す。
   サーバー送信は一切しない（音源はブラウザの外に出ない）。
   受け取り側が読み込んだらエントリは削除され、古いエントリも
   定期的に掃除される。連携は公式サイト上の両ページ同士のみ
   （同梱版・単体ZIP版とは受け渡しできない）。
   ========================================================= */
(function () {
  "use strict";
  var DB_NAME = "oshbell-tools-handoff";
  var STORE = "handoff";
  var MAX_AGE_MS = 60 * 60 * 1000; /* 1時間で失効 */
  var MAX_BYTES = 512 * 1024 * 1024; /* 512MB 超は受け渡し不可 */

  function openDb() {
    return new Promise(function (resolve, reject) {
      if (!window.indexedDB) { reject(new Error("このブラウザは IndexedDB に対応していません")); return; }
      var req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = function () {
        var db = req.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: "id" });
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error || new Error("受け渡し用の保存領域を開けませんでした")); };
    });
  }
  function tx(db, mode) {
    return db.transaction(STORE, mode).objectStore(STORE);
  }
  function reqToPromise(req) {
    return new Promise(function (resolve, reject) {
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error || new Error("受け渡しデータの操作に失敗しました")); };
    });
  }
  function makeId() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return "h" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
  }

  /* 古い（失効した）エントリを掃除する。失敗しても黙って続行。 */
  function cleanup() {
    return openDb().then(function (db) {
      return reqToPromise(tx(db, "readonly").getAll()).then(function (all) {
        var now = Date.now();
        var stale = (all || []).filter(function (r) { return !r || !r.createdAt || (now - r.createdAt) > MAX_AGE_MS; });
        if (!stale.length) { db.close(); return; }
        var store = tx(db, "readwrite");
        stale.forEach(function (r) { if (r && r.id) store.delete(r.id); });
        return new Promise(function (resolve) {
          store.transaction.oncomplete = function () { db.close(); resolve(); };
          store.transaction.onerror = function () { db.close(); resolve(); };
        });
      });
    }).catch(function () { /* 掃除失敗は無視 */ });
  }

  /* record: { from, to, name, type, blob, markerStart, markerEnd, sourceName, sourceStart, sourceEnd }
     戻り値: Promise<id> */
  function send(record) {
    if (!record || !record.blob) return Promise.reject(new Error("送るファイルがありません"));
    if (record.blob.size > MAX_BYTES) {
      return Promise.reject(new Error("ファイルが大きすぎて受け渡しできません（" +
        Math.round(record.blob.size / 1048576) + " MB）。上限は約512MBです。ファイルを開き直す形でご利用ください。"));
    }
    var rec = {
      id: makeId(),
      createdAt: Date.now(),
      from: record.from || "",
      to: record.to || "",
      name: record.name || "audio.wav",
      type: record.type || (record.blob && record.blob.type) || "application/octet-stream",
      blob: record.blob,
      markerStart: (typeof record.markerStart === "number") ? record.markerStart : null,
      markerEnd: (typeof record.markerEnd === "number") ? record.markerEnd : null,
      sourceName: record.sourceName || "",
      sourceStart: (typeof record.sourceStart === "number") ? record.sourceStart : null,
      sourceEnd: (typeof record.sourceEnd === "number") ? record.sourceEnd : null
    };
    return cleanup().then(function () { return openDb(); }).then(function (db) {
      return reqToPromise(tx(db, "readwrite").put(rec)).then(function () {
        db.close();
        return rec.id;
      }, function (err) {
        db.close();
        if (err && (err.name === "QuotaExceededError")) {
          throw new Error("ブラウザの保存容量が足りず、受け渡しできませんでした。ファイルを開き直す形でご利用ください。");
        }
        throw err || new Error("受け渡しデータの保存に失敗しました");
      });
    });
  }

  /* id のエントリを取り出して削除する（1回だけ受け取れる）。無ければ null。 */
  function receive(id) {
    if (!id) return Promise.resolve(null);
    return openDb().then(function (db) {
      return reqToPromise(tx(db, "readonly").get(id)).then(function (rec) {
        var del = reqToPromise(tx(db, "readwrite").delete(id)).catch(function () {});
        return del.then(function () {
          db.close();
          if (!rec) return null;
          if (rec.createdAt && (Date.now() - rec.createdAt) > MAX_AGE_MS) return null;
          return rec;
        });
      });
    });
  }

  /* 受け渡し用URLを作って新しいタブで開く。ポップアップが
     ブロックされた場合は同じタブで遷移する。
     クリック直後に空タブを開いておくことでブロックを避ける。 */
  function openTarget(url) {
    var win = null;
    try { win = window.open("", "_blank"); } catch (e) { win = null; }
    return {
      go: function (finalUrl) {
        if (win && !win.closed) { win.location.href = finalUrl; }
        else { window.location.href = finalUrl; }
      },
      abort: function () { if (win && !win.closed) { try { win.close(); } catch (e) {} } }
    };
  }

  window.OshbellHandoff = {
    send: send,
    receive: receive,
    cleanup: cleanup,
    openTarget: openTarget,
    maxBytes: MAX_BYTES
  };
})();
