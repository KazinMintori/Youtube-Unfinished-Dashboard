(() => {
  const dictionaries = {
    en: {
      forceStop: "Force stop",
      reset: "Reset extension", resetConfirm: "Stop the scan and delete all saved videos, scan progress and settings? The History tab will reload. Your YouTube history is unchanged.", cancel: "Cancel", statusResetting: "Resetting…", resetFailed: "Reset failed. Please try again.", showMore: "Show more",
      language: "Language", popupHero: "Scan your YouTube history.", openDashboard: "Open dashboard →",
      ready: "Ready.", scan: "Scan", stop: "Stop", privacy: "Data stays in this browser.",
      statusOpening: "Opening YouTube History…", statusStarting: "Starting…",
      statusSyncing: "Checking the latest videos first: {scanned} scanned · {unfinished} unfinished",
      statusScanning: "Scanning: {scanned} videos · {unfinished} unfinished",
      statusBackground: "Scanning in the background: {scanned} videos · {unfinished} unfinished",
      statusRecovering: "Recovering the scan automatically…", statusPaused: "Paused by Chrome. It will resume when the tab wakes.",
      statusWaitingNetwork: "Waiting for an internet connection…", statusStopping: "Stopping…",
      statusSaving: "Saving results…", statusCompleted: "History scan complete. {unfinished} unfinished videos saved.",
      statusSynced: "Latest videos are synced. {unfinished} unfinished videos saved.",
      statusStopped: "Stopped safely. {unfinished} unfinished videos saved.",
      statusStalled: "YouTube stopped loading more items. Results were saved.",
      statusInterrupted: "The scan was interrupted. Saved progress will continue next time.",
      statusNoAccess: "No history videos were found. Check that YouTube is signed in.",
      statusPageChanged: "The History tab moved to another page.", statusTabClosed: "The History tab was closed.",
      statusIdle: "Ready. {unfinished} unfinished videos saved.", dashboardTitle: "Unfinished videos",
      library: "PERSONAL LIBRARY", continueTitle: "Continue where you left off.", loadingList: "Loading your list…",
      searchPlaceholder: "Search videos or channels…", sortLabel: "Sort", sortRecent: "Recently found",
      sortProgressDesc: "Closest to finished", sortProgressAsc: "Just started", sortTitle: "By title",
      emptyTitle: "No unfinished videos yet", emptyText: "Use Scan from the extension popup to build your list.",
      summary: "{total} videos waiting for you{filtered}.", filtered: " · {count} results", noVideos: "Your list is empty.",
      unknownTitle: "Untitled video", unknownChannel: "Unknown channel", thumbnailAlt: "Thumbnail: {title}",
      remaining: "About {percent}% remaining", remove: "Remove from dashboard"
    },
    vi: {
      forceStop: "Buộc dừng",
      reset: "Đặt lại extension", resetConfirm: "Dừng quét và xóa toàn bộ video đã lưu, tiến trình và cài đặt? Tab Lịch sử sẽ tải lại. Lịch sử YouTube của bạn vẫn được giữ nguyên.", cancel: "Hủy", statusResetting: "Đang đặt lại…", resetFailed: "Đặt lại thất bại. Hãy thử lại.", showMore: "Xem thêm",
      language: "Ngôn ngữ", popupHero: "Quét lịch sử YouTube của bạn.", openDashboard: "Mở dashboard →",
      ready: "Sẵn sàng.", scan: "Quét", stop: "Dừng", privacy: "Dữ liệu chỉ được lưu trong trình duyệt này.",
      statusOpening: "Đang mở Lịch sử YouTube…", statusStarting: "Đang bắt đầu…",
      statusSyncing: "Đang kiểm tra video mới nhất trước: {scanned} đã quét · {unfinished} đang xem dở",
      statusScanning: "Đang quét: {scanned} video · {unfinished} đang xem dở",
      statusBackground: "Đang quét nền: {scanned} video · {unfinished} đang xem dở",
      statusRecovering: "Đang tự khôi phục quá trình quét…", statusPaused: "Chrome đang tạm đóng băng tab. Sẽ tự tiếp tục khi tab hoạt động lại.",
      statusWaitingNetwork: "Đang chờ kết nối Internet…", statusStopping: "Đang dừng…",
      statusSaving: "Đang lưu kết quả…", statusCompleted: "Đã quét xong. Đã lưu {unfinished} video đang xem dở.",
      statusSynced: "Đã đồng bộ video mới nhất. Đã lưu {unfinished} video đang xem dở.",
      statusStopped: "Đã dừng an toàn. Đã lưu {unfinished} video đang xem dở.",
      statusStalled: "YouTube đã ngừng tải thêm. Kết quả đã được lưu.",
      statusInterrupted: "Quá trình quét bị gián đoạn. Lần sau sẽ tiếp tục từ dữ liệu đã lưu.",
      statusNoAccess: "Không tìm thấy lịch sử. Hãy kiểm tra trạng thái đăng nhập YouTube.",
      statusPageChanged: "Tab Lịch sử đã chuyển sang trang khác.", statusTabClosed: "Tab Lịch sử đã bị đóng.",
      statusIdle: "Sẵn sàng. Đã lưu {unfinished} video đang xem dở.", dashboardTitle: "Video đang xem dở",
      library: "THƯ VIỆN CÁ NHÂN", continueTitle: "Tiếp tục nơi bạn đã dừng.", loadingList: "Đang tải danh sách…",
      searchPlaceholder: "Tìm video hoặc kênh…", sortLabel: "Sắp xếp", sortRecent: "Mới tìm thấy",
      sortProgressDesc: "Gần xem xong", sortProgressAsc: "Mới bắt đầu", sortTitle: "Theo tiêu đề",
      emptyTitle: "Chưa có video đang xem dở", emptyText: "Hãy dùng nút Quét trong popup của extension.",
      summary: "{total} video đang chờ bạn quay lại{filtered}.", filtered: " · {count} kết quả", noVideos: "Danh sách đang trống.",
      unknownTitle: "Video không có tiêu đề", unknownChannel: "Không rõ kênh", thumbnailAlt: "Ảnh thu nhỏ: {title}",
      remaining: "Còn khoảng {percent}%", remove: "Xóa khỏi dashboard"
    },
    es: {
      forceStop: "Forzar detención",
      reset: "Restablecer extensión", resetConfirm: "¿Detener el análisis y borrar vídeos, progreso y ajustes guardados? La pestaña se recargará. Tu historial de YouTube se conserva.", cancel: "Cancelar", statusResetting: "Restableciendo…", resetFailed: "No se pudo restablecer. Inténtalo de nuevo.", showMore: "Mostrar más",
      language: "Idioma", popupHero: "Analiza tu historial de YouTube.", openDashboard: "Abrir panel →",
      ready: "Listo.", scan: "Analizar", stop: "Detener", privacy: "Los datos permanecen en este navegador.",
      statusOpening: "Abriendo el historial de YouTube…", statusStarting: "Iniciando…",
      statusSyncing: "Comprobando primero los vídeos recientes: {scanned} analizados · {unfinished} sin terminar",
      statusScanning: "Analizando: {scanned} vídeos · {unfinished} sin terminar",
      statusBackground: "Analizando en segundo plano: {scanned} vídeos · {unfinished} sin terminar",
      statusRecovering: "Recuperando el análisis…", statusPaused: "Chrome pausó la pestaña. Continuará cuando se reactive.",
      statusWaitingNetwork: "Esperando conexión a Internet…", statusStopping: "Deteniendo…", statusSaving: "Guardando resultados…",
      statusCompleted: "Análisis completo. {unfinished} vídeos guardados.", statusSynced: "Vídeos recientes sincronizados. {unfinished} guardados.",
      statusStopped: "Detenido de forma segura. {unfinished} vídeos guardados.", statusStalled: "YouTube dejó de cargar. Los resultados se guardaron.",
      statusInterrupted: "El análisis se interrumpió. Continuará desde los datos guardados.",
      statusNoAccess: "No se encontró historial. Comprueba el inicio de sesión.",
      statusPageChanged: "La pestaña salió del historial.", statusTabClosed: "Se cerró la pestaña del historial.",
      statusIdle: "Listo. {unfinished} vídeos guardados.", dashboardTitle: "Vídeos sin terminar",
      library: "BIBLIOTECA PERSONAL", continueTitle: "Continúa donde lo dejaste.", loadingList: "Cargando la lista…",
      searchPlaceholder: "Buscar vídeos o canales…", sortLabel: "Ordenar", sortRecent: "Encontrados recientemente",
      sortProgressDesc: "Más cerca de terminar", sortProgressAsc: "Recién empezados", sortTitle: "Por título",
      emptyTitle: "Aún no hay vídeos", emptyText: "Usa Analizar en la ventana de la extensión.",
      summary: "{total} vídeos te esperan{filtered}.", filtered: " · {count} resultados", noVideos: "La lista está vacía.",
      unknownTitle: "Vídeo sin título", unknownChannel: "Canal desconocido", thumbnailAlt: "Miniatura: {title}",
      remaining: "Queda aproximadamente {percent}%", remove: "Quitar del panel"
    },
    ja: {
      forceStop: "強制停止",
      reset: "拡張機能をリセット", resetConfirm: "スキャンを停止し、保存した動画、進行状況、設定をすべて削除しますか？履歴タブは再読み込みされます。YouTube の履歴は保持されます。", cancel: "キャンセル", statusResetting: "リセット中…", resetFailed: "リセットに失敗しました。再試行してください。", showMore: "さらに表示",
      language: "言語", popupHero: "YouTube の履歴をスキャン。", openDashboard: "ダッシュボードを開く →",
      ready: "準備完了。", scan: "スキャン", stop: "停止", privacy: "データはこのブラウザ内に保存されます。",
      statusOpening: "YouTube の履歴を開いています…", statusStarting: "開始しています…",
      statusSyncing: "最新動画を先に確認中: {scanned}本 · 未完了 {unfinished}本",
      statusScanning: "スキャン中: {scanned}本 · 未完了 {unfinished}本",
      statusBackground: "バックグラウンドでスキャン中: {scanned}本 · 未完了 {unfinished}本",
      statusRecovering: "スキャンを復旧しています…", statusPaused: "Chrome がタブを休止中です。復帰後に続行します。",
      statusWaitingNetwork: "インターネット接続を待っています…", statusStopping: "停止しています…", statusSaving: "結果を保存しています…",
      statusCompleted: "スキャン完了。未完了動画を{unfinished}本保存しました。", statusSynced: "最新動画を同期しました。未完了{unfinished}本。",
      statusStopped: "安全に停止しました。未完了動画を{unfinished}本保存しました。", statusStalled: "追加読み込みが停止しました。結果は保存済みです。",
      statusInterrupted: "スキャンが中断されました。次回は保存地点から続行します。",
      statusNoAccess: "履歴が見つかりません。ログインを確認してください。",
      statusPageChanged: "履歴タブが別のページに移動しました。", statusTabClosed: "履歴タブが閉じられました。",
      statusIdle: "準備完了。未完了動画を{unfinished}本保存済み。", dashboardTitle: "未完了の動画",
      library: "個人ライブラリ", continueTitle: "続きから再生しましょう。", loadingList: "一覧を読み込んでいます…",
      searchPlaceholder: "動画またはチャンネルを検索…", sortLabel: "並べ替え", sortRecent: "最近見つかった順",
      sortProgressDesc: "完了に近い順", sortProgressAsc: "見始めた順", sortTitle: "タイトル順",
      emptyTitle: "未完了の動画はまだありません", emptyText: "拡張機能のポップアップからスキャンしてください。",
      summary: "再開できる動画が{total}本あります{filtered}。", filtered: " · {count}件", noVideos: "一覧は空です。",
      unknownTitle: "タイトルなし", unknownChannel: "不明なチャンネル", thumbnailAlt: "サムネイル: {title}",
      remaining: "残り約{percent}%", remove: "一覧から削除"
    }
  };

  let language = "en";

  function t(key, variables = {}) {
    const template = dictionaries[language]?.[key] || dictionaries.en[key] || key;
    return template.replace(/\{(\w+)\}/g, (_, name) => String(variables[name] ?? ""));
  }

  function apply(root = document) {
    root.documentElement.lang = language;
    root.querySelectorAll("[data-i18n]").forEach((node) => { node.textContent = t(node.dataset.i18n); });
    root.querySelectorAll("[data-i18n-placeholder]").forEach((node) => { node.placeholder = t(node.dataset.i18nPlaceholder); });
    root.querySelectorAll("[data-i18n-title]").forEach((node) => {
      const value = t(node.dataset.i18nTitle);
      node.title = value;
      node.setAttribute("aria-label", value);
    });
    root.querySelectorAll("[data-i18n-label]").forEach((node) => node.setAttribute("aria-label", t(node.dataset.i18nLabel)));
  }

  async function init(root = document) {
    const { settings = {} } = await chrome.storage.local.get("settings");
    language = dictionaries[settings.language] ? settings.language : "en";
    apply(root);
    root.querySelectorAll("[data-language-select]").forEach((select) => { select.value = language; });
  }

  async function setLanguage(next, root = document) {
    language = dictionaries[next] ? next : "en";
    const { settings = {} } = await chrome.storage.local.get("settings");
    await chrome.storage.local.set({ settings: { ...settings, language } });
    apply(root);
  }

  window.AppI18n = { t, init, apply, setLanguage, get language() { return language; } };
})();
