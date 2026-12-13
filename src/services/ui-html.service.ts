const escapeHtml = (value: string) =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const themeBootScript = `
(() => {
  const savedTheme = localStorage.getItem("amiminn-room-theme");
  const prefersDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
  const theme = savedTheme || (prefersDark ? "dark" : "light");
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme;
})();`;

const sharedScript = `
(() => {
  const root = document.documentElement;
  const appRoot = document.querySelector("[data-app-root]");
  let currentCleanup = null;
  let navigationController = null;

  const setTheme = (theme) => {
    root.dataset.theme = theme;
    root.style.colorScheme = theme;
    localStorage.setItem("amiminn-room-theme", theme);
    document.querySelector('meta[name="theme-color"]')?.setAttribute(
      "content",
      theme === "dark" ? "#19192b" : "#f5f5f5",
    );
  };

  const cleanupCurrentPage = () => {
    if (!currentCleanup) return;

    const cleanup = currentCleanup;
    currentCleanup = null;

    try {
      cleanup();
    } catch (error) {
      console.error("Page cleanup failed", error);
    }
  };

  const runPageScript = (source) => {
    if (!source.trim()) return;

    const script = document.createElement("script");
    script.textContent = source;
    document.body.appendChild(script);
    script.remove();
  };

  const swapPage = (nextDocument, url, replace) => {
    const nextRoot = nextDocument.querySelector("[data-app-root]");
    const nextScript = nextDocument.querySelector("[data-page-script]");

    if (!appRoot || !nextRoot || !nextScript) {
      throw new Error("Navigation response is missing app markup.");
    }

    cleanupCurrentPage();
    document.title = nextDocument.title;
    document.body.className = nextDocument.body.className;
    appRoot.replaceChildren(...Array.from(nextRoot.childNodes).map((node) => node.cloneNode(true)));

    if (replace) history.replaceState({ roomApp: true }, "", url);
    else history.pushState({ roomApp: true }, "", url);

    if (url.hash) {
      document.getElementById(decodeURIComponent(url.hash.slice(1)))?.scrollIntoView();
    } else {
      window.scrollTo(0, 0);
    }

    runPageScript(nextScript.textContent || "");
    window.dispatchEvent(new CustomEvent("room:navigated", { detail: { url: url.href } }));
  };

  const navigate = async (value, options = {}) => {
    const url = value instanceof URL ? value : new URL(value, window.location.href);

    if (url.origin !== window.location.origin) {
      window.location.assign(url.href);
      return;
    }

    navigationController?.abort();
    const controller = new AbortController();
    navigationController = controller;
    root.dataset.navigating = "true";

    try {
      const response = await fetch(url.href, {
        headers: { accept: "text/html", "x-room-navigation": "1" },
        credentials: "same-origin",
        cache: "no-store",
        signal: controller.signal,
      });
      const contentType = response.headers.get("content-type") || "";

      if (!contentType.includes("text/html")) {
        throw new Error("Navigation response is not HTML.");
      }

      const markup = await response.text();
      if (controller.signal.aborted) return;

      const nextDocument = new DOMParser().parseFromString(markup, "text/html");
      swapPage(nextDocument, new URL(response.url || url.href), options.replace === true);
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      console.error("Client navigation failed", error);
      window.location.assign(url.href);
    } finally {
      if (navigationController === controller) {
        navigationController = null;
        delete root.dataset.navigating;
      }
    }
  };

  window.RoomApp = {
    navigate,
    registerCleanup(cleanup) {
      cleanupCurrentPage();
      currentCleanup = typeof cleanup === "function" ? cleanup : null;
    },
  };

  document.addEventListener("click", (event) => {
    const themeButton = event.target.closest?.("[data-theme-toggle]");

    if (themeButton) {
      setTheme(root.dataset.theme === "dark" ? "light" : "dark");
      return;
    }

    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }

    const anchor = event.target.closest?.("a[href]");
    if (!anchor || anchor.target || anchor.hasAttribute("download") || anchor.dataset.noRouter !== undefined) {
      return;
    }

    const url = new URL(anchor.href, window.location.href);
    if (url.origin !== window.location.origin || !["http:", "https:"].includes(url.protocol)) {
      return;
    }

    if (
      url.pathname === window.location.pathname &&
      url.search === window.location.search &&
      url.hash
    ) {
      return;
    }

    event.preventDefault();
    navigate(url);
  });

  window.addEventListener("popstate", () => {
    navigate(window.location.href, { replace: true });
  });
  window.addEventListener("pagehide", cleanupCurrentPage);
  history.replaceState({ roomApp: true }, "", window.location.href);
})();`;

const styles = `
  :root {
    --page:#f5f5f5;--card:#fff;--ink:#17172a;--muted:#64748b;--border:#15162a;
    --shadow:#64748b;--grid:rgba(21,22,42,.08);--cyan:#A6FAFF;--lime:#B8FF9F;
    --yellow:#FFF59F;--pink:#FFA6F6;--focus:#EC3C77;--danger:#FF9F9F;--radius:6px;
  }
  html[data-theme="dark"]{--page:#19192b;--card:#17172a;--ink:#f1f5f9;--muted:#94a3b8;--border:#e5e7eb;--grid:rgba(255,255,255,.055)}
  *{box-sizing:border-box}html,body{min-height:100%;margin:0}
  [data-app-root]{min-height:100%}
  html[data-navigating="true"] [data-app-root]{opacity:.72;pointer-events:none}
  body{min-width:320px;overflow-x:hidden;color:var(--ink);background-color:var(--page);background-image:linear-gradient(var(--grid) 2px,transparent 2px),linear-gradient(90deg,var(--grid) 2px,transparent 2px);background-size:56px 56px;font-family:"Fredoka",sans-serif;transition:background-color 180ms ease,color 180ms ease}
  body.chat-page{height:100dvh;overflow:hidden}
  button,input,textarea{font:inherit}button{color:inherit}a{color:inherit;text-decoration:none}
  button,a{-webkit-tap-highlight-color:transparent;cursor:pointer}
  .sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
  .page-shell{width:100%;max-width:760px;margin:0 auto;padding:48px 24px 64px;animation:page-in 220ms ease-out both}
  .page-header{display:grid;grid-template-columns:minmax(44px,1fr) auto minmax(44px,1fr);align-items:center;gap:12px;margin-bottom:28px}
  .header-copy{min-width:0;text-align:center}.header-copy h1{margin:4px 0 0;font-size:32px;line-height:1;font-weight:700}
  .eyebrow{margin:0;color:var(--muted);font-size:11px;font-weight:700;line-height:1.25;text-transform:uppercase;letter-spacing:.28em}
  .header-actions{display:flex;justify-content:flex-end;align-items:center;gap:12px}
  .icon{width:20px;height:20px;flex:none}
  .icon-button,.neo-button{display:inline-flex;align-items:center;justify-content:center;gap:8px;border:2px solid var(--border);border-radius:var(--radius);background:var(--card);box-shadow:4px 4px 0 0 var(--shadow);font-weight:700;transition:transform 150ms ease,box-shadow 150ms ease,background-color 150ms ease}
  .icon-button:hover,.neo-button:hover{transform:translateY(-1px);box-shadow:2px 2px 0 0 var(--shadow)}
  .icon-button:active,.neo-button:active{transform:translateY(0)}
  .icon-button:focus-visible,.neo-button:focus-visible,input:focus-visible,textarea:focus-visible,.room-row:focus-visible{outline:4px solid rgba(166,250,255,.8);outline-offset:2px}
  .icon-button{width:44px;height:44px;flex:none}
  .back-button{justify-self:start;width:auto;padding:0 12px;font-size:14px;min-height:44px}
  .theme-sun{display:none;line-height:0}html[data-theme="dark"] .theme-sun{display:inline-flex}html[data-theme="dark"] .theme-moon{display:none}
  .card{overflow:hidden;border:2px solid var(--border);border-radius:var(--radius);background:var(--card);box-shadow:4px 4px 0 0 var(--shadow)}
  .badge{display:inline-flex;align-items:center;gap:5px;min-height:24px;padding:2px 9px;border:2px solid var(--border);border-radius:999px;background:var(--yellow);color:#15162a;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.06em}
  .badge.cyan{background:var(--cyan)}.badge.pink{background:var(--pink)}.badge.lime{background:var(--lime)}.badge.plain{background:var(--card);color:var(--ink)}
  .join-card{padding:24px}
  .join-form{display:grid;gap:14px}
  .field-label{font-size:13px;font-weight:700}
  .field-input{width:100%;min-height:48px;padding:10px 13px;border:2px solid var(--border);border-radius:var(--radius);outline:none;background:var(--card);color:var(--ink);box-shadow:4px 4px 0 0 var(--shadow);font-family:"JetBrains Mono",monospace}
  .checkbox-row{display:flex;align-items:flex-start;gap:10px}
  .checkbox-row input{width:20px;height:20px;margin:2px 0 0;accent-color:var(--focus)}
  .checkbox-copy{min-width:0}.checkbox-copy span{display:block;font-size:14px;font-weight:700}
  .checkbox-copy small{display:block;margin-top:2px;color:var(--muted);font-size:12px;font-weight:600;line-height:1.45}
  .join-submit{min-height:48px;border-color:#15162a;background:var(--lime);color:#15162a}
  .join-submit[disabled]{opacity:.55;pointer-events:none}
  .form-error{margin:0;padding:10px 13px;border:2px solid var(--border);border-radius:var(--radius);background:var(--danger);color:#15162a;font-size:13px;font-weight:700}
  .guest-line{margin:14px 0 0;color:var(--muted);font-size:12px;font-weight:600}
  .section-title{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:32px 0 14px}
  .section-title h2{margin:0;font-size:18px;font-weight:700}
  .section-title span{color:var(--muted);font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.14em}
  .room-list{display:grid}
  .room-row{display:flex;align-items:center;gap:14px;width:100%;padding:14px 16px;border:0;border-bottom:2px solid var(--border);background:transparent;text-align:left;transition:background-color 120ms ease}
  .room-row:last-child{border-bottom:0}
  .room-row:hover{background:rgba(166,250,255,.25)}
  html[data-theme="dark"] .room-row:hover{background:rgba(166,250,255,.08)}
  .room-row-icon{display:inline-flex;align-items:center;justify-content:center;width:34px;height:34px;flex:none;border:2px solid var(--border);border-radius:var(--radius);background:var(--cyan);box-shadow:2px 2px 0 0 var(--shadow);color:#000}
  .room-row-icon .icon{width:16px;height:16px}
  .room-row-copy{min-width:0;flex:1}
  .room-row-copy strong{display:block;overflow:hidden;font-size:14px;font-weight:700;text-overflow:ellipsis;white-space:nowrap;font-family:"JetBrains Mono",monospace}
  .room-row-copy span{display:block;margin-top:3px;color:var(--muted);font-size:12px;font-weight:600}
  .room-row-arrow{flex:none;color:var(--muted);font-size:20px;line-height:1}
  .list-state{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;min-height:160px;padding:24px 20px;text-align:center}
  .list-state strong{color:var(--muted);font-size:14px}
  .list-state p{max-width:340px;margin:0;color:var(--muted);font-size:12px;font-weight:600;line-height:1.5}
  .skeleton-row{display:flex;align-items:center;gap:14px;padding:14px 16px;border-bottom:2px solid var(--border)}
  .skeleton-row:last-child{border-bottom:0}
  .skeleton-block{border-radius:var(--radius);background:var(--grid);animation:skeleton-pulse 1.1s ease-in-out infinite}
  .skeleton-icon{width:34px;height:34px;flex:none}
  .skeleton-lines{flex:1;display:grid;gap:8px}
  .skeleton-line{height:12px}.skeleton-line.short{width:40%}
  .chat-shell{display:flex;height:100dvh;min-height:0;max-width:760px;margin:0 auto;padding:16px 16px 12px;flex-direction:column}
  .chat-card{display:flex;flex:1;min-height:0;flex-direction:column}
  .chat-header{display:flex;align-items:center;gap:12px;padding:12px 14px;border-bottom:2px solid var(--border)}
  .chat-header-copy{min-width:0;flex:1}
  .chat-room-name{display:flex;align-items:center;gap:8px;min-width:0}
  .chat-room-name h1{margin:0;overflow:hidden;font-size:18px;font-weight:700;text-overflow:ellipsis;white-space:nowrap;font-family:"JetBrains Mono",monospace}
  .chat-meta{display:flex;flex-wrap:wrap;align-items:center;gap:6px 12px;margin-top:4px;color:var(--muted);font-size:11px;font-weight:700}
  .conn-dot{display:inline-block;width:8px;height:8px;margin-right:5px;border:1px solid var(--border);border-radius:999px;background:var(--yellow);vertical-align:0}
  .chat-meta [data-conn-state="connected"] .conn-dot{background:var(--lime)}
  .chat-meta [data-conn-state="offline"] .conn-dot,.chat-meta [data-conn-state="error"] .conn-dot{background:var(--danger)}
  .message-scroll{position:relative;flex:1;min-height:0;overflow-y:auto;padding:18px 14px;overscroll-behavior:contain;scrollbar-width:none;-ms-overflow-style:none}
  .message-scroll::-webkit-scrollbar{display:none;width:0;height:0;background:transparent}
  .load-older{display:flex;margin:0 auto 18px;padding:7px 14px;font-size:12px;background:var(--yellow);color:#15162a;border-color:#15162a}
  .load-older[hidden]{display:none}
  .message-list{display:grid;gap:12px;min-height:100%;align-content:end}
  .message-item{display:grid;gap:3px;justify-items:start;max-width:82%}
  .message-item.own{justify-self:end;justify-items:end}
  .message-author{margin:0 2px;color:var(--muted);font-size:11px;font-weight:700}
  .message-bubble{padding:9px 12px;border:2px solid var(--border);border-radius:var(--radius);background:var(--card);box-shadow:3px 3px 0 0 var(--shadow);font-size:14px;font-weight:500;line-height:1.5;overflow-wrap:anywhere;white-space:pre-wrap}
  .message-bubble a{color:inherit;text-decoration:underline;text-decoration-thickness:2px;text-underline-offset:2px;word-break:break-word}
  .message-bubble a:hover{color:var(--focus)}
  .message-item.own .message-bubble{background:var(--cyan);color:#15162a}
  .message-time{margin:0 2px;color:var(--muted);font-size:10px;font-weight:700}
  .chat-empty{margin:24px auto;color:var(--muted);font-size:13px;font-weight:600;text-align:center}
  .new-messages{position:sticky;bottom:6px;display:none;justify-self:center;margin-top:10px;padding:7px 14px;font-size:12px;border-color:#15162a;background:var(--yellow);color:#15162a}
  .new-messages.is-visible{display:inline-flex}
  .typing-line{min-height:20px;margin:0;padding:0 16px 6px;color:var(--muted);font-size:12px;font-weight:600;font-style:italic}
  .typing-line:empty{min-height:0;padding:0}
  .composer{display:flex;align-items:flex-end;gap:10px;padding:12px 14px;border-top:2px solid var(--border)}
  .composer textarea{flex:1;min-height:48px;max-height:140px;padding:12px 13px;border:2px solid var(--border);border-radius:var(--radius);outline:none;background:var(--card);color:var(--ink);box-shadow:3px 3px 0 0 var(--shadow);resize:none;overflow-y:auto;scrollbar-width:none;-ms-overflow-style:none;line-height:1.45}
  .composer textarea::-webkit-scrollbar{display:none}
  .chat-card{position:relative}
  .chat-card.is-dragging::after{content:"Drop file to attach";position:absolute;inset:0;z-index:5;display:grid;place-items:center;border:3px dashed var(--border);border-radius:var(--radius);background:rgba(166,250,255,.88);color:#15162a;font-size:18px;font-weight:700;pointer-events:none}
  .composer-attach{width:48px;height:48px;flex:none;background:var(--yellow);color:#15162a;border-color:#15162a}
  .composer-attach[hidden]{display:none}
  .composer-attach[disabled]{opacity:.55;pointer-events:none}
  .attachment-chip{display:flex;align-items:center;gap:8px;margin:0 14px 8px;padding:6px 10px;border:2px solid var(--border);border-radius:var(--radius);background:var(--card);font-size:12px;font-weight:700}
  .attachment-chip[hidden]{display:none}
  .attachment-chip span{min-width:0;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .attachment-chip button{min-height:28px;padding:0 10px;font-size:11px;box-shadow:2px 2px 0 0 var(--shadow)}
  .attachment-file{display:flex;align-items:center;gap:8px;margin:0 0 6px;font-weight:700;white-space:normal}
  .attachment-file small{color:var(--muted);font-size:11px;font-weight:600;white-space:nowrap}
  .message-item.own .attachment-file small{color:#334155}
  .attachment-image{display:block;max-width:100%;max-height:260px;margin:0 0 6px;border:2px solid var(--border);border-radius:var(--radius);background:var(--card)}
  .composer-send{width:48px;height:48px;flex:none;border-color:#15162a;background:var(--lime);color:#15162a}
  .composer-send[disabled]{opacity:.55;pointer-events:none}
  .chat-notice{margin:10px 14px 0;padding:9px 12px;border:2px solid var(--border);border-radius:var(--radius);background:var(--danger);color:#15162a;font-size:12px;font-weight:700}
  .chat-notice[hidden]{display:none}
  .full-state{display:grid;min-height:60dvh;place-items:center;text-align:center}
  .full-state .card{max-width:420px;padding:24px}
  .full-state h1{margin:6px 0 0;font-size:28px}
  .full-state p{margin:12px 0 0;color:var(--muted);font-size:14px;font-weight:600;line-height:1.6}
  .full-state .neo-button{min-height:44px;margin-top:18px;padding:0 16px}
  .detail-shell{width:100%;max-width:760px;margin:0 auto;padding:32px 24px 64px}
  .detail-header{display:flex;align-items:center;gap:14px;margin-bottom:24px}
  .detail-header-copy{min-width:0;flex:1}
  .detail-header h1{margin:2px 0 0;overflow:hidden;font-family:"JetBrains Mono",monospace;font-size:26px;text-overflow:ellipsis;white-space:nowrap}
  .detail-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}
  .detail-stat{padding:16px}
  .detail-stat span{display:block;color:var(--muted);font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.1em}
  .detail-stat strong{display:block;margin-top:7px;overflow-wrap:anywhere;font-size:16px}
  .detail-wide{grid-column:1/-1}
  .room-url-row{display:flex;align-items:stretch;gap:10px;margin-top:9px}
  .room-url-row input{min-width:0;flex:1;padding:10px 12px;border:2px solid var(--border);border-radius:var(--radius);outline:none;background:var(--card);color:var(--ink);box-shadow:3px 3px 0 0 var(--shadow);font-family:"JetBrains Mono",monospace;font-size:13px}
  .room-url-copy{min-height:44px;padding:0 16px;background:var(--cyan);color:#15162a;border-color:#15162a}
  .room-url-status{display:block;min-height:17px;margin-top:8px;color:var(--muted);font-size:11px;font-weight:700}
  .detail-actions{display:flex;flex-wrap:wrap;gap:12px;margin-top:20px}
  .detail-actions .neo-button{min-height:44px;padding:0 16px}
  .owner-note{margin:14px 0 0;color:var(--muted);font-size:12px;font-weight:600;line-height:1.55}
  .danger-card{margin-top:26px;padding:20px;border-color:#15162a;background:var(--danger);color:#15162a}
  .danger-card h2{margin:0;font-size:20px}
  .danger-card p{margin:8px 0 0;font-size:13px;font-weight:600;line-height:1.55}
  .delete-form{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:end;gap:12px;margin-top:16px}
  .delete-field{display:grid;gap:7px}
  .delete-field label{font-size:12px;font-weight:700}
  .delete-field input{width:100%;min-height:46px;padding:10px 12px;border:2px solid #15162a;border-radius:var(--radius);outline:none;background:#fff;color:#15162a;box-shadow:3px 3px 0 0 #64748b;font-family:"JetBrains Mono",monospace}
  .delete-button{min-height:46px;padding:0 16px;border-color:#15162a;background:#15162a;color:#fff;box-shadow:3px 3px 0 0 #64748b}
  .delete-button[disabled]{opacity:.5;pointer-events:none}
  .delete-error{grid-column:1/-1;margin:0;font-size:12px;font-weight:700}
  .delete-error[hidden]{display:none}
  @keyframes page-in{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:translateY(0)}}
  @keyframes skeleton-pulse{0%,100%{opacity:.55}50%{opacity:1}}
  @media(max-width:560px){
    .page-shell{padding:20px 14px 48px}
    .page-header{margin-bottom:20px}
    .header-copy h1{font-size:24px}
    .join-card{padding:16px}
    .message-item{max-width:92%}
    .chat-shell{padding:0}
    .chat-card{border:0;border-radius:0;box-shadow:none}
    .chat-header{padding:12px 12px 10px;background:var(--card)}
    .message-scroll{padding:16px 12px}
    .typing-line{padding:6px 12px;background:var(--card)}
    .composer{padding:10px 12px 12px;background:var(--card)}
    .detail-shell{padding:18px 14px 48px}
    .detail-header{margin-bottom:18px}
    .detail-header h1{font-size:21px}
    .detail-grid{grid-template-columns:1fr;gap:10px}
    .detail-wide{grid-column:auto}
    .room-url-row{display:grid;grid-template-columns:minmax(0,1fr) auto}
    .danger-card{padding:16px}
    .delete-form{grid-template-columns:1fr}
    .delete-button{width:100%}
  }
  @media(prefers-reduced-motion:reduce){*,*::before,*::after{animation-duration:.01ms!important;transition-duration:.01ms!important}}
`;

const themeToggleButton = `<button class="icon-button" type="button" data-theme-toggle aria-label="Toggle theme">
  <span class="theme-moon" aria-hidden="true"><svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg></span>
  <span class="theme-sun" aria-hidden="true"><svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/></svg></span>
</button>`;

const layout = ({
  title,
  body,
  script,
  bodyClass = "",
}: {
  title: string;
  body: string;
  script: string;
  bodyClass?: string;
}) => `<!doctype html>
<html lang="en" data-theme="light">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <meta name="theme-color" content="#f5f5f5" />
  <title>${escapeHtml(title)}</title>
  <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Fredoka:wght@400;500;600;700&family=JetBrains+Mono:wght@500;600;700&display=swap" rel="stylesheet" />
  <script>${themeBootScript}</script>
  <style>${styles}</style>
</head>
<body${bodyClass ? ` class="${escapeHtml(bodyClass)}"` : ""}>
<div data-app-root>${body}</div>
  <script>${sharedScript}</script>
  <script data-page-script>${script}</script>
</body>
</html>`;

const homeScript = `
(() => {
  const form = document.querySelector("[data-join-form]");
  const input = document.querySelector("[data-room-input]");
  const checkbox = document.querySelector("[data-private-checkbox]");
  const submit = document.querySelector("[data-join-submit]");
  const errorBox = document.querySelector("[data-form-error]");
  const guestLine = document.querySelector("[data-guest-line]");
  const listBox = document.querySelector("[data-room-list]");
  const codePattern = /^[a-z0-9_-]{3,64}$/;
  let refreshTimer;

  const showError = (message) => {
    errorBox.textContent = message;
    errorBox.hidden = !message;
  };

  const relativeTime = (timestamp) => {
    const diff = Date.now() - timestamp;
    if (diff < 45000) return "Active just now";
    const minutes = Math.floor(diff / 60000);
    if (minutes < 60) return "Active " + Math.max(minutes, 1) + "m ago";
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return "Active " + hours + "h ago";
    return "Active " + Math.floor(hours / 24) + "d ago";
  };

  const roomIcon = '<span class="room-row-icon" aria-hidden="true"><svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg></span>';

  const renderRooms = (rooms) => {
    listBox.replaceChildren();
    if (!rooms.length) {
      const state = document.createElement("div");
      state.className = "list-state";
      state.innerHTML = "<strong>No public rooms yet.</strong><p>Create the first one above. Public rooms show up here instantly.</p>";
      listBox.appendChild(state);
      return;
    }
    for (const room of rooms) {
      const row = document.createElement("a");
      row.className = "room-row";
      row.href = "/r/" + encodeURIComponent(room.code);
      row.innerHTML = roomIcon + '<span class="room-row-copy"><strong></strong><span></span></span><span class="room-row-arrow" aria-hidden="true">&rsaquo;</span>';
      row.querySelector("strong").textContent = room.code;
      row.querySelector(".room-row-copy > span").textContent = relativeTime(room.lastActivityAt);
      listBox.appendChild(row);
    }
  };

  const renderListError = () => {
    listBox.replaceChildren();
    const state = document.createElement("div");
    state.className = "list-state";
    state.innerHTML = "<strong>Could not load public rooms.</strong><p>Check your connection. The list retries automatically.</p>";
    listBox.appendChild(state);
  };

  const loadRooms = async () => {
    try {
      const response = await fetch("/api/rooms/public");
      const result = await response.json();
      if (!result.success) throw new Error("failed");
      renderRooms(result.data.rooms);
    } catch {
      renderListError();
    }
  };

  const loadSession = async () => {
    try {
      const response = await fetch("/api/session");
      const result = await response.json();
      if (result.success && guestLine) {
        guestLine.textContent = "You are " + result.data.displayName;
      }
    } catch {
      /* non-fatal */
    }
  };

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const code = input.value.trim().toLowerCase();
    if (!codePattern.test(code)) {
      showError("Room code must be 3-64 characters: a-z, 0-9, - or _.");
      input.focus();
      return;
    }
    showError("");
    submit.disabled = true;
    submit.textContent = "Joining\\u2026";
    try {
      const response = await fetch("/api/rooms/resolve", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code, private: checkbox.checked }),
      });
      const result = await response.json();
      if (!result.success) {
        showError(result.error?.message || "Could not create or join the room.");
        return;
      }
      await window.RoomApp.navigate(
        "/r/" + encodeURIComponent(result.data.room.code),
      );
    } catch {
      showError("Network error. Try again.");
    } finally {
      submit.disabled = false;
      submit.textContent = "Create or Join Room";
    }
  });

  loadSession();
  loadRooms();
  refreshTimer = window.setInterval(() => {
    if (!document.hidden) loadRooms();
  }, 15000);
  window.RoomApp.registerCleanup(() => window.clearInterval(refreshTimer));
})();`;

export const renderHomePage = (appName: string) =>
  layout({
    title: appName,
    script: homeScript,
    body: `<div class="page-shell">
  <header class="page-header">
    <span></span>
    <div class="header-copy">
      <p class="eyebrow">Amiminn</p>
      <h1>${escapeHtml(appName)}</h1>
    </div>
    <div class="header-actions">${themeToggleButton}</div>
  </header>
  <section class="card join-card">
    <form class="join-form" data-join-form novalidate>
      <div>
        <label class="field-label" for="room-code">Room</label>
        <input
          class="field-input"
          id="room-code"
          name="room"
          type="text"
          placeholder="general"
          autocomplete="off"
          autocapitalize="off"
          spellcheck="false"
          maxlength="64"
          required
          data-room-input
          style="margin-top:6px"
        />
      </div>
      <label class="checkbox-row">
        <input type="checkbox" name="private" data-private-checkbox />
        <span class="checkbox-copy">
          <span>Private</span>
          <small>Private rooms are unlisted. Anyone with the room code can still join.</small>
        </span>
      </label>
      <p class="form-error" data-form-error hidden></p>
      <button class="neo-button join-submit" type="submit" data-join-submit>Create or Join Room</button>
    </form>
    <p class="guest-line" data-guest-line></p>
  </section>
  <div class="section-title">
    <h2>Public Rooms</h2>
    <span>Most active first</span>
  </div>
  <section class="card">
    <div class="room-list" data-room-list>
      <div class="skeleton-row"><span class="skeleton-block skeleton-icon"></span><span class="skeleton-lines"><span class="skeleton-block skeleton-line short"></span><span class="skeleton-block skeleton-line"></span></span></div>
      <div class="skeleton-row"><span class="skeleton-block skeleton-icon"></span><span class="skeleton-lines"><span class="skeleton-block skeleton-line short"></span><span class="skeleton-block skeleton-line"></span></span></div>
      <div class="skeleton-row"><span class="skeleton-block skeleton-icon"></span><span class="skeleton-lines"><span class="skeleton-block skeleton-line short"></span><span class="skeleton-block skeleton-line"></span></span></div>
    </div>
  </section>
</div>`,
  });

export const renderRoomNotFoundPage = (appName: string, roomCode: string) =>
  layout({
    title: `${appName} | Room not found`,
    script: "",
    body: `<div class="page-shell">
  <div class="full-state">
    <section class="card">
      <p class="eyebrow">Amiminn Room</p>
      <h1>Room not found</h1>
      <p>The room <strong>${escapeHtml(roomCode)}</strong> does not exist yet. Go back and create it from the homepage.</p>
      <a class="neo-button" href="/">Back to home</a>
    </section>
  </div>
</div>`,
  });

export const renderInvalidRoomPage = (appName: string) =>
  layout({
    title: `${appName} | Invalid room`,
    script: "",
    body: `<div class="page-shell">
  <div class="full-state">
    <section class="card">
      <p class="eyebrow">Amiminn Room</p>
      <h1>Invalid room code</h1>
      <p>Room codes are 3-64 characters using a-z, 0-9, dashes or underscores.</p>
      <a class="neo-button" href="/">Back to home</a>
    </section>
  </div>
</div>`,
  });

const roomDetailScript = `
(() => {
  const config = JSON.parse(document.getElementById("room-detail-config").textContent);
  const form = document.querySelector("[data-delete-room-form]");
  const input = document.querySelector("[data-delete-room-input]");
  const button = document.querySelector("[data-delete-room-button]");
  const errorBox = document.querySelector("[data-delete-room-error]");
  const roomUrlInput = document.querySelector("[data-room-url]");
  const copyUrlButton = document.querySelector("[data-copy-room-url]");
  const copyUrlStatus = document.querySelector("[data-copy-room-url-status]");
  let copyStatusTimer = null;

  copyUrlButton?.addEventListener("click", async () => {
    if (!roomUrlInput) return;

    try {
      await navigator.clipboard.writeText(roomUrlInput.value);
      copyUrlButton.textContent = "Copied";
      if (copyUrlStatus) copyUrlStatus.textContent = "Room URL copied.";
    } catch {
      roomUrlInput.focus();
      roomUrlInput.select();
      if (copyUrlStatus) copyUrlStatus.textContent = "Copy the selected URL manually.";
    }

    if (copyStatusTimer) window.clearTimeout(copyStatusTimer);
    copyStatusTimer = window.setTimeout(() => {
      copyUrlButton.textContent = "Copy";
      if (copyUrlStatus) copyUrlStatus.textContent = "";
    }, 1800);
  });

  window.RoomApp.registerCleanup(() => {
    if (copyStatusTimer) window.clearTimeout(copyStatusTimer);
  });

  if (!form || !input || !button || !errorBox) return;

  const updateButton = () => {
    button.disabled = input.value.trim() !== config.roomCode;
  };

  input.addEventListener("input", updateButton);

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    updateButton();
    if (button.disabled) return;

    button.disabled = true;
    button.textContent = "Deleting room...";
    errorBox.hidden = true;

    try {
      const response = await fetch(
        "/api/rooms/" + encodeURIComponent(config.roomCode),
        { method: "DELETE", credentials: "same-origin" },
      );
      const result = await response.json();

      if (!response.ok || !result.success) {
        throw new Error(result.error?.message || "Room could not be deleted.");
      }

      await window.RoomApp.navigate("/", { replace: true });
    } catch (error) {
      errorBox.textContent = error instanceof Error
        ? error.message
        : "Room could not be deleted.";
      errorBox.hidden = false;
      button.textContent = "Delete room permanently";
      updateButton();
    }
  });

  updateButton();
})();`;

export const renderRoomDetailPage = ({
  appName,
  room,
  roomUrl,
  onlineCount,
  isOwner,
}: {
  appName: string;
  room: {
    code: string;
    private: boolean;
    createdAt: number;
    lastActivityAt: number;
    creatorDisplayName: string | null;
    messageCount: number;
    participantCount: number;
  };
  roomUrl: string;
  onlineCount: number;
  isOwner: boolean;
}) => {
  const dateFormatter = new Intl.DateTimeFormat("id-ID", {
    dateStyle: "long",
    timeStyle: "short",
    timeZone: "Asia/Jakarta",
  });
  const roomPath = `/r/${encodeURIComponent(room.code)}`;

  return layout({
    title: `${appName} | ${room.code} info`,
    script: roomDetailScript,
    body: `<main class="detail-shell">
  <header class="detail-header">
    <a class="icon-button" href="${roomPath}" aria-label="Back to room">
      <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 12H5m7-7-7 7 7 7"/></svg>
    </a>
    <div class="detail-header-copy">
      <p class="eyebrow">Room information</p>
      <h1>${escapeHtml(room.code)}</h1>
    </div>
    ${themeToggleButton}
  </header>

  <section class="detail-grid" aria-label="Room details">
    <article class="card detail-stat"><span>Visibility</span><strong>${room.private ? "Private / Unlisted" : "Public"}</strong></article>
    <article class="card detail-stat"><span>Online now</span><strong>${onlineCount}</strong></article>
    <article class="card detail-stat"><span>Total messages</span><strong>${room.messageCount}</strong></article>
    <article class="card detail-stat"><span>Participants</span><strong>${room.participantCount}</strong></article>
    <article class="card detail-stat"><span>Created</span><strong>${escapeHtml(dateFormatter.format(new Date(room.createdAt)))}</strong></article>
    <article class="card detail-stat"><span>Last activity</span><strong>${escapeHtml(dateFormatter.format(new Date(room.lastActivityAt)))}</strong></article>
    <article class="card detail-stat detail-wide">
      <span>Room URL</span>
      <div class="room-url-row">
        <input type="text" readonly value="${escapeHtml(roomUrl)}" aria-label="Room URL" data-room-url />
        <button class="neo-button room-url-copy" type="button" data-copy-room-url>Copy</button>
      </div>
      <small class="room-url-status" data-copy-room-url-status aria-live="polite"></small>
    </article>
    <article class="card detail-stat detail-wide"><span>Created by</span><strong>${escapeHtml(isOwner ? "You" : room.creatorDisplayName || "Unknown guest")}</strong><p class="owner-note">Room ownership follows the guest session stored in the browser that created it.</p></article>
  </section>

  <div class="detail-actions">
    <a class="neo-button" href="${roomPath}">Back to chat</a>
  </div>

  ${isOwner
    ? `<section class="card danger-card">
    <h2>Danger zone</h2>
    <p>Deleting this room permanently removes every message and disconnects everyone currently inside. This cannot be undone.</p>
    <form class="delete-form" data-delete-room-form>
      <div class="delete-field">
        <label for="delete-room-confirm">Type <strong>${escapeHtml(room.code)}</strong> to confirm</label>
        <input id="delete-room-confirm" type="text" autocomplete="off" spellcheck="false" data-delete-room-input />
      </div>
      <button class="neo-button delete-button" type="submit" data-delete-room-button disabled>Delete room permanently</button>
      <p class="delete-error" data-delete-room-error hidden></p>
    </form>
  </section>`
    : `<section class="card danger-card">
    <h2>Room deletion</h2>
    <p>Only the guest session that created this room can delete the room and its complete chat history.</p>
  </section>`}

  <script type="application/json" id="room-detail-config">${JSON.stringify({ roomCode: room.code })}</script>
</main>`,
  });
};

export const renderRoomPageLayout = ({
  appName,
  roomCode,
  isPrivate,
  script,
}: {
  appName: string;
  roomCode: string;
  isPrivate: boolean;
  script: string;
}) =>
  layout({
    title: `${appName} | ${roomCode}`,
    script,
    bodyClass: "chat-page",
    body: `<div class="chat-shell">
  <section class="card chat-card">
    <header class="chat-header">
      <a class="icon-button" href="/" aria-label="Back to home">
        <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 12H5m7-7-7 7 7 7"/></svg>
      </a>
      <div class="chat-header-copy">
        <div class="chat-room-name">
          <h1><a href="/r/${encodeURIComponent(roomCode)}/info" aria-label="View room information">${escapeHtml(roomCode)}</a></h1>
          <span class="badge ${isPrivate ? "pink" : "cyan"}">${isPrivate ? "Private" : "Public"}</span>
        </div>
        <p class="chat-meta">
          <span data-conn-wrap data-conn-state="connecting"><span class="conn-dot" aria-hidden="true"></span><span data-conn-label role="status">Connecting&hellip;</span></span>
          <span data-online-count>0 online</span>
          <span data-guest-label></span>
        </p>
      </div>
      ${themeToggleButton}
    </header>
    <p class="chat-notice" data-chat-notice hidden></p>
    <div class="message-scroll" data-message-scroll>
      <button class="neo-button load-older" type="button" data-load-older hidden>Load older messages</button>
      <div class="message-list" data-message-list>
        <p class="chat-empty" data-chat-empty>No messages yet. Say hello!</p>
      </div>
      <button class="neo-button new-messages" type="button" data-new-messages>New messages &darr;</button>
    </div>
    <p class="typing-line" data-typing-line aria-live="polite"></p>
    <div class="attachment-chip" data-attachment-chip hidden>
      <span data-attachment-name></span>
      <button class="neo-button" type="button" data-attachment-clear>Remove</button>
    </div>
    <form class="composer" data-composer>
      <input class="sr-only" type="file" tabindex="-1" aria-hidden="true" data-attachment-input />
      <button class="icon-button composer-attach" type="button" data-attachment-button aria-label="Attach file" hidden>
        <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>
      </button>
      <label class="sr-only" for="composer-input">Message</label>
      <textarea id="composer-input" placeholder="Message&hellip;" rows="1" maxlength="2000" data-composer-input></textarea>
      <button class="icon-button composer-send" type="submit" data-composer-send aria-label="Send message">
        <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/></svg>
      </button>
    </form>
  </section>
  <script type="application/json" id="room-config">${JSON.stringify({ roomCode })}</script>
</div>`,
  });
