/* PAMO database sync.
   Your website keeps working exactly as before (localStorage = fast local copy).
   This file mirrors user / wishlist / cart / orders / contact messages to the
   SQLite database through server.py, and restores them when the user logs in
   from another browser or device. If the server is offline the site still works. */
(function () {
    "use strict";

    var API = location.protocol === "file:" ? "http://localhost:8000" : "";
    var K_USER = "pamo_user", K_WISH = "pamo_wishlist", K_CART = "pamo_cart", K_ORD = "pamo_orders";
    var K_OWNER = "pamo_db_owner";          // whose wishlist/cart the local copy currently holds
    var rawSet = Storage.prototype.setItem, rawGet = Storage.prototype.getItem;

    function read(k, fallback) {
        try { var v = JSON.parse(rawGet.call(localStorage, k)); return v == null ? fallback : v; }
        catch (e) { return fallback; }
    }
    function write(k, v) { try { rawSet.call(localStorage, k, JSON.stringify(v)); } catch (e) {} }

    function call(method, url, body) {
        return fetch(API + url, {
            method: method,
            headers: { "Content-Type": "application/json" },
            body: body ? JSON.stringify(body) : undefined
        }).then(function (r) { return r.ok ? r.json() : Promise.reject(r.status); });
    }

    /* ---------- local -> database ---------- */
    var timers = {};
    function later(name, fn) { clearTimeout(timers[name]); timers[name] = setTimeout(fn, 400); }

    function pushUser() {
        var u = read(K_USER, null);
        if (!u || !u.mobile) return Promise.resolve();
        return call("POST", "/api/user", u).catch(warn);
    }
    function pushLists() {
        var u = read(K_USER, null);
        if (!u || !u.mobile) return;
        if (read(K_OWNER, u.mobile) !== u.mobile) return;     // never write another person's cart
        call("PUT", "/api/state", { mobile: u.mobile, wishlist: read(K_WISH, []), cart: read(K_CART, []) })
            .then(function () { write(K_OWNER, u.mobile); }).catch(warn);
    }
    function pushOrders() {
        var u = read(K_USER, null);
        if (!u || !u.mobile) return;
        var mine = read(K_ORD, []).filter(function (o) { return o && o.mobile === u.mobile; });
        if (mine.length) call("POST", "/api/orders", { mobile: u.mobile, orders: mine }).catch(warn);
    }
    function warn(e) { console.warn("[PAMO db] not saved to server:", e); }

    /* watch the website's own saves */
    Storage.prototype.setItem = function (k, v) {
        rawSet.call(this, k, v);
        if (this !== localStorage) return;
        if (k === K_USER) later("user", function () { pushUser().then(pull); });
        else if (k === K_WISH || k === K_CART) later("lists", pushLists);
        else if (k === K_ORD) later("orders", pushOrders);
    };

    /* ---------- database -> local (login on a new browser / device) ---------- */
    function pull() {
        var u = read(K_USER, null);
        if (!u || !u.mobile) return;
        call("GET", "/api/state?mobile=" + encodeURIComponent(u.mobile)).then(function (s) {
            var sameOwner = read(K_OWNER, u.mobile) === u.mobile;
            var wish = sameOwner ? read(K_WISH, []) : [];
            var cart = sameOwner ? read(K_CART, []) : [];
            var orders = read(K_ORD, []);
            var changed = !sameOwner && (read(K_WISH, []).length || read(K_CART, []).length);

            /* restore saved profile (photo, address...) that this browser does not have yet */
            var lu = read(K_USER, null), uch = false;
            if (s.user && lu) {
                Object.keys(s.user).forEach(function (k) { if (lu[k] == null || lu[k] === "") { lu[k] = s.user[k]; uch = true; } });
                if (uch) { write(K_USER, lu); changed = true; }
            }

            (s.wishlist || []).forEach(function (k) { if (wish.indexOf(k) === -1) { wish.push(k); changed = true; } });
            (s.cart || []).forEach(function (c) {
                var f = cart.filter(function (x) { return x.key === c.key; })[0];
                if (!f) { cart.push({ key: c.key, qty: c.qty }); changed = true; }
            });
            var have = {};
            orders.forEach(function (o) { have[o.id] = 1; });
            (s.orders || []).forEach(function (o) {
                if (!have[o.id]) { orders.push(o); changed = true; }
                else orders.forEach(function (x) { if (x.id === o.id && o.status && x.status !== o.status) { x.status = o.status; changed = true; } });
            });
            orders.sort(function (a, b) { return b.ts - a.ts; });

            write(K_WISH, wish); write(K_CART, cart); write(K_ORD, orders); write(K_OWNER, u.mobile);
            if (changed && !sessionStorage.getItem("pamo_db_reloaded")) {
                sessionStorage.setItem("pamo_db_reloaded", "1");   // reload once so the page shows the restored data
                location.reload();
            } else { sessionStorage.removeItem("pamo_db_reloaded"); }
            pushLists(); pushOrders();
        }).catch(warn);
    }

    /* ---------- contact form -> database ---------- */
    document.addEventListener("submit", function (e) {
        if (!e.target || e.target.id !== "ct-form") return;
        var g = function (id) { return (document.getElementById(id).value || "").trim(); };
        var name = g("ct-name"), email = g("ct-email"), msg = g("ct-text");
        if (name && msg && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            call("POST", "/api/contact", { name: name, email: email, message: msg }).catch(warn);
        }
    }, true);   // capture phase: runs before the form is reset

    /* on every page load, if someone is logged in, refresh from the database */
    window.addEventListener("load", function () { if (read(K_USER, null)) pull(); });
})();
