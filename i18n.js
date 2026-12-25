const dictionaries = {
  en: {
    title: "Unfinished videos", headline: "Continue where you left off.",
    settings: "Settings", theme: "Theme", themeRed: "Black and red", themeDark: "Dark", themeLight: "Light", data: "Your data", done: "Done",
    putBackTitle: "Put {title} back",
    members: "Members only", finish: "Mark as watched on YouTube", finishTitle: "Mark {title} as watched on YouTube", finishing: "Marking as watched: {title}",
    finished: "YouTube now shows it as watched: {title}", finishUnavailable: "YouTube does not let this account open the video, so it cannot be marked as watched.", finishTooLong: "YouTube records only the first 24 hours of a video, so this one cannot be marked as watched.",
    finishFailed: "YouTube did not record it. Check that your watch history is turned on, then try again.",
    finishRefused: "YouTube could not be reached. The video is still on your list.", finishSlow: "YouTube counts {title} only after its full length. This runs in the background for about {time} while the browser is open.",
    marking: "Marking as watched…", markingLeft: "Marking, {time} left", notMarked: "Not marked as watched", stopTitle: "Stop marking {title}", tryAgain: "Try again",
    removeOne: "Take off the list", membersNote: "These videos are now for the channel's members. Without a membership, YouTube does not let you open them or mark them as watched.",
    membersFound: { one: "{count} video on your list is now members-only.", other: "{count} videos on your list are now members-only." }, language: "Language",
    scan: "Scan History", stop: "Stop", stopping: "Stopping…",
    connecting: "Connecting to YouTube…", scanning: "Videos read: {read}. Unfinished: {found}.",
    summary: { one: "{count} video, about {time} left to watch.", other: "{count} videos, about {time} left to watch." },
    now: "just now", complete: "Last scan {ago}: your whole History, {read} videos, read in {seconds}.",
    stopped: "Scan stopped after {read} videos. Everything found so far is in the list.",
    signedOut: "You are not signed in to YouTube in this browser. Sign in, then scan again.", openYouTube: "Open YouTube",
    offline: "No internet connection. Everything found so far is in the list.",
    refused: "YouTube stopped answering. Wait a few minutes, then scan again. Everything found so far is in the list.",
    unreadable: "YouTube's reply could not be read, so this extension may need an update. Your saved list was kept.",
    empty: "YouTube returned no videos. Check that your watch history is turned on.",
    noProgress: "YouTube sent no watch progress this time. Your saved list was kept.",
    incomplete: "YouTube left out part of your History this time. Scan again to fill the gap.",
    all: "All", started: "Just started", middle: "In progress", ending: "Almost done", missing: "Not in History", removed: "Removed",
    missingNote: "Found by an earlier scan, but no longer in your YouTube History.",
    removedNote: "A removed video returns by itself once you watch more of it.", removeAll: "Remove all",
    search: "Search by title or channel", sort: "Sort", recent: "Recently watched", shortest: "Least time left",
    furthest: "Closest to finished", byTitle: "Title", left: "{time} left", length: "{time} long", watched: "{percent} watched",
    membersOnly: "Members only", untitled: "Untitled video",
    remove: "Remove", removeTitle: "Remove {title}", putBack: "Put back", removedOne: "Removed: {title}",
    removedMany: { one: "{count} video removed.", other: "{count} videos removed." }, undo: "Undo",
    firstTitle: "Your list is empty", firstText: "Press Scan History. The extension reads your whole YouTube History and lists every video you have not finished.",
    noneText: "Your History has no unfinished videos.", noMatch: "No video matches.",
    export: "Save a backup", import: "Load a backup", imported: { one: "{count} video added from the backup.", other: "{count} videos added from the backup." },
    importFailed: "This file is not a valid backup.", reset: "Delete all data",
    barsKept: { one: "The progress bar of {count} watched video is kept.", other: "The progress bars of {count} watched videos are kept." },
    resetText: "Delete the saved list, progress bars and settings of this extension? Bars that YouTube itself has forgotten cannot be recovered. Your YouTube History is not affected.", cancel: "Cancel", delete: "Delete",
    privacy: "Your list stays in this browser.", failed: "That did not work. Please try again."
  },
  vi: {
    title: "Video đang xem dở", headline: "Tiếp tục nơi bạn đã dừng.",
    settings: "Cài đặt", theme: "Giao diện", themeRed: "Đen đỏ", themeDark: "Tối", themeLight: "Sáng", data: "Dữ liệu của bạn", done: "Xong",
    putBackTitle: "Đưa {title} trở lại",
    members: "Hội viên", finish: "Đánh dấu đã xem hết trên YouTube", finishTitle: "Đánh dấu {title} đã xem hết trên YouTube", finishing: "Đang đánh dấu đã xem hết: {title}",
    finished: "YouTube đã ghi nhận xem hết: {title}", finishUnavailable: "YouTube không cho tài khoản này mở video nên không thể đánh dấu đã xem hết.", finishTooLong: "YouTube chỉ ghi nhận 24 giờ đầu của một video nên video này không thể đánh dấu đã xem hết.",
    finishFailed: "YouTube chưa ghi nhận. Hãy kiểm tra xem nhật ký xem có đang bật không rồi thử lại.",
    finishRefused: "Không kết nối được với YouTube. Video vẫn còn trong danh sách.", finishSlow: "YouTube chỉ tính {title} khi đủ thời lượng. Việc này chạy nền khoảng {time} trong lúc trình duyệt còn mở.",
    marking: "Đang đánh dấu…", markingLeft: "Đang đánh dấu, còn {time}", notMarked: "Chưa đánh dấu được", stopTitle: "Dừng đánh dấu {title}", tryAgain: "Thử lại",
    removeOne: "Bỏ khỏi danh sách", membersNote: "Những video này nay chỉ dành cho hội viên của kênh. Nếu chưa là hội viên, YouTube không cho bạn mở hay đánh dấu đã xem hết.",
    membersFound: "Có {count} video trong danh sách đã bị chuyển thành chỉ dành cho hội viên.", language: "Ngôn ngữ",
    scan: "Quét Lịch sử", stop: "Dừng", stopping: "Đang dừng…",
    connecting: "Đang kết nối với YouTube…", scanning: "Đã đọc {read} video, có {found} video xem dở.",
    summary: "{count} video, còn khoảng {time} để xem.",
    now: "vừa xong", complete: "Lần quét gần nhất {ago}: đã đọc toàn bộ Lịch sử gồm {read} video trong {seconds}.",
    stopped: "Đã dừng sau {read} video. Những gì tìm được đều có trong danh sách.",
    signedOut: "Trình duyệt này chưa đăng nhập YouTube. Hãy đăng nhập rồi quét lại.", openYouTube: "Mở YouTube",
    offline: "Không có kết nối mạng. Những gì tìm được đều có trong danh sách.",
    refused: "YouTube ngừng phản hồi. Hãy chờ vài phút rồi quét lại. Những gì tìm được đều có trong danh sách.",
    unreadable: "Không đọc được phản hồi của YouTube, có thể tiện ích cần cập nhật. Danh sách đã lưu vẫn được giữ.",
    empty: "YouTube không trả về video nào. Hãy kiểm tra xem nhật ký xem có đang bật không.",
    noProgress: "Lần này YouTube không gửi tiến độ xem. Danh sách đã lưu vẫn được giữ.",
    incomplete: "Lần này YouTube bỏ sót một phần Lịch sử. Hãy quét lại để bù phần thiếu.",
    all: "Tất cả", started: "Mới bắt đầu", middle: "Đang xem", ending: "Sắp xong", missing: "Không còn trong Lịch sử", removed: "Đã bỏ",
    missingNote: "Lần quét trước tìm thấy, nhưng nay không còn trong Lịch sử YouTube của bạn.",
    removedNote: "Video đã bỏ sẽ tự quay lại khi bạn xem tiếp.", removeAll: "Bỏ tất cả",
    search: "Tìm theo tên video hoặc kênh", sort: "Sắp xếp", recent: "Xem gần đây", shortest: "Còn ít thời gian nhất",
    furthest: "Gần xem xong nhất", byTitle: "Tên video", left: "Còn {time}", length: "Dài {time}", watched: "Đã xem {percent}",
    membersOnly: "Chỉ dành cho hội viên", untitled: "Video không có tên",
    remove: "Bỏ", removeTitle: "Bỏ {title}", putBack: "Đưa trở lại", removedOne: "Đã bỏ: {title}",
    removedMany: "Đã bỏ {count} video.", undo: "Hoàn tác",
    firstTitle: "Danh sách đang trống", firstText: "Bấm Quét Lịch sử. Tiện ích sẽ đọc toàn bộ Lịch sử YouTube và liệt kê mọi video bạn chưa xem xong.",
    noneText: "Lịch sử của bạn không có video nào xem dở.", noMatch: "Không có video nào khớp.",
    export: "Lưu bản sao", import: "Nạp bản sao", imported: "Đã thêm {count} video từ bản sao.",
    importFailed: "Tệp này không phải bản sao hợp lệ.", reset: "Xóa mọi dữ liệu",
    barsKept: "Đang giữ thanh tiến độ của {count} video đã xem.",
    resetText: "Xóa danh sách, thanh tiến độ và cài đặt đã lưu của tiện ích? Thanh nào YouTube đã quên thì không lấy lại được. Lịch sử YouTube của bạn không bị ảnh hưởng.", cancel: "Hủy", delete: "Xóa",
    privacy: "Danh sách chỉ nằm trong trình duyệt này.", failed: "Chưa thực hiện được. Hãy thử lại."
  },
  es: {
    title: "Vídeos sin terminar", headline: "Continúa donde lo dejaste.",
    settings: "Ajustes", theme: "Tema", themeRed: "Negro y rojo", themeDark: "Oscuro", themeLight: "Claro", data: "Tus datos", done: "Listo",
    putBackTitle: "Devolver {title}",
    members: "Miembros", finish: "Marcar como visto en YouTube", finishTitle: "Marcar {title} como visto en YouTube", finishing: "Marcando como visto: {title}",
    finished: "YouTube ya lo muestra como visto: {title}", finishUnavailable: "YouTube no permite abrir este vídeo con esta cuenta, así que no se puede marcar como visto.", finishTooLong: "YouTube solo registra las primeras 24 horas de un vídeo, así que este no se puede marcar como visto.",
    finishFailed: "YouTube no lo registró. Comprueba que el historial de reproducciones esté activado e inténtalo de nuevo.",
    finishRefused: "No se pudo conectar con YouTube. El vídeo sigue en tu lista.", finishSlow: "YouTube solo cuenta {title} tras su duración completa. Sigue en segundo plano unos {time} mientras el navegador esté abierto.",
    marking: "Marcando como visto…", markingLeft: "Marcando, quedan {time}", notMarked: "No se marcó como visto", stopTitle: "Dejar de marcar {title}", tryAgain: "Reintentar",
    removeOne: "Quitar de la lista", membersNote: "Estos vídeos ahora son solo para miembros del canal. Sin ser miembro, YouTube no permite abrirlos ni marcarlos como vistos.",
    membersFound: { one: "{count} vídeo de tu lista ahora es solo para miembros.", other: "{count} vídeos de tu lista ahora son solo para miembros." }, language: "Idioma",
    scan: "Analizar historial", stop: "Detener", stopping: "Deteniendo…",
    connecting: "Conectando con YouTube…", scanning: "Vídeos leídos: {read}. Sin terminar: {found}.",
    summary: { one: "{count} vídeo, unos {time} por ver.", other: "{count} vídeos, unos {time} por ver." },
    now: "ahora mismo", complete: "Último análisis {ago}: todo tu historial, {read} vídeos, leído en {seconds}.",
    stopped: "Análisis detenido tras {read} vídeos. Lo encontrado hasta ahora está en la lista.",
    signedOut: "No has iniciado sesión en YouTube en este navegador. Inicia sesión y vuelve a analizar.", openYouTube: "Abrir YouTube",
    offline: "No hay conexión a Internet. Lo encontrado hasta ahora está en la lista.",
    refused: "YouTube dejó de responder. Espera unos minutos y vuelve a analizar. Lo encontrado hasta ahora está en la lista.",
    unreadable: "No se pudo leer la respuesta de YouTube; quizá la extensión necesite actualizarse. Se conservó tu lista.",
    empty: "YouTube no devolvió vídeos. Comprueba que el historial de reproducciones esté activado.",
    noProgress: "Esta vez YouTube no envió el progreso. Se conservó tu lista.",
    incomplete: "Esta vez YouTube omitió parte del historial. Vuelve a analizar para completarlo.",
    all: "Todos", started: "Recién empezados", middle: "En curso", ending: "Casi terminados", missing: "Fuera del historial", removed: "Quitados",
    missingNote: "Encontrados en un análisis anterior, pero ya no están en tu historial de YouTube.",
    removedNote: "Un vídeo quitado vuelve solo cuando lo sigues viendo.", removeAll: "Quitar todos",
    search: "Buscar por título o canal", sort: "Ordenar", recent: "Vistos recientemente", shortest: "Menos tiempo restante",
    furthest: "Más cerca de terminar", byTitle: "Título", left: "Quedan {time}", length: "Dura {time}", watched: "{percent} visto",
    membersOnly: "Solo para miembros", untitled: "Vídeo sin título",
    remove: "Quitar", removeTitle: "Quitar {title}", putBack: "Devolver", removedOne: "Quitado: {title}",
    removedMany: { one: "{count} vídeo quitado.", other: "{count} vídeos quitados." }, undo: "Deshacer",
    firstTitle: "Tu lista está vacía", firstText: "Pulsa Analizar historial. La extensión lee todo tu historial de YouTube y muestra cada vídeo que no has terminado.",
    noneText: "Tu historial no tiene vídeos sin terminar.", noMatch: "Ningún vídeo coincide.",
    export: "Guardar una copia", import: "Cargar una copia", imported: { one: "{count} vídeo añadido desde la copia.", other: "{count} vídeos añadidos desde la copia." },
    importFailed: "Este archivo no es una copia válida.", reset: "Borrar todos los datos",
    barsKept: { one: "Se conserva la barra de progreso de {count} vídeo visto.", other: "Se conservan las barras de progreso de {count} vídeos vistos." },
    resetText: "¿Borrar la lista, las barras de progreso y los ajustes guardados de esta extensión? Las barras que YouTube ya olvidó no se pueden recuperar. Tu historial de YouTube no cambia.", cancel: "Cancelar", delete: "Borrar",
    privacy: "Tu lista permanece en este navegador.", failed: "No funcionó. Inténtalo de nuevo."
  },
  ja: {
    title: "見終わっていない動画", headline: "続きから再生しましょう。",
    settings: "設定", theme: "テーマ", themeRed: "黒と赤", themeDark: "ダーク", themeLight: "ライト", data: "データ", done: "完了",
    putBackTitle: "{title} を戻す",
    members: "メンバー限定", finish: "YouTube で視聴済みにする", finishTitle: "{title} を YouTube で視聴済みにする", finishing: "視聴済みにしています：{title}",
    finished: "YouTube に視聴済みと記録されました：{title}", finishUnavailable: "このアカウントでは動画を開けないため、視聴済みにできません。", finishTooLong: "YouTube が記録するのは動画の最初の 24 時間までのため、この動画は視聴済みにできません。",
    finishFailed: "YouTube に記録されませんでした。再生履歴が有効か確認してから、もう一度お試しください。",
    finishRefused: "YouTube に接続できませんでした。動画は一覧に残っています。", finishSlow: "YouTube は {title} を全編の長さが経過して初めて視聴済みとします。ブラウザを開いている間、約 {time} バックグラウンドで続きます。",
    marking: "視聴済みにしています…", markingLeft: "処理中、残り {time}", notMarked: "視聴済みにできませんでした", stopTitle: "{title} の処理を中止", tryAgain: "再試行",
    removeOne: "一覧から外す", membersNote: "これらの動画はチャンネルのメンバー限定になりました。メンバーでない場合、YouTube では開くことも視聴済みにすることもできません。",
    membersFound: "一覧の {count} 本がメンバー限定になりました。", language: "言語",
    scan: "履歴をスキャン", stop: "停止", stopping: "停止しています…",
    connecting: "YouTube に接続しています…", scanning: "読み取り {read} 本、未完了 {found} 本",
    summary: "{count} 本、残り約 {time}",
    now: "たった今", complete: "前回のスキャン（{ago}）：履歴全体 {read} 本を {seconds}で読み取りました。",
    stopped: "{read} 本を読み取った時点で停止しました。見つかった動画は一覧にあります。",
    signedOut: "このブラウザで YouTube にログインしていません。ログインしてからもう一度スキャンしてください。", openYouTube: "YouTube を開く",
    offline: "インターネットに接続されていません。見つかった動画は一覧にあります。",
    refused: "YouTube が応答しなくなりました。数分待ってからもう一度スキャンしてください。見つかった動画は一覧にあります。",
    unreadable: "YouTube の応答を読み取れませんでした。拡張機能の更新が必要な可能性があります。保存済みの一覧は保持されています。",
    empty: "YouTube から動画が返されませんでした。再生履歴がオンになっているか確認してください。",
    noProgress: "今回は YouTube から視聴の進み具合が届きませんでした。保存済みの一覧は保持されています。",
    incomplete: "今回は YouTube の履歴の一部が欠けていました。もう一度スキャンしてください。",
    all: "すべて", started: "見始めたばかり", middle: "視聴中", ending: "もうすぐ完了", missing: "履歴にない", removed: "外した動画",
    missingNote: "以前のスキャンで見つかりましたが、現在の YouTube 履歴にはありません。",
    removedNote: "外した動画は、続きを見ると自動的に戻ります。", removeAll: "すべて外す",
    search: "タイトルまたはチャンネルで検索", sort: "並べ替え", recent: "最近見た順", shortest: "残り時間が短い順",
    furthest: "完了に近い順", byTitle: "タイトル順", left: "残り {time}", length: "長さ {time}", watched: "{percent} 視聴済み",
    membersOnly: "メンバー限定", untitled: "タイトルなし",
    remove: "外す", removeTitle: "{title} を外す", putBack: "戻す", removedOne: "外しました：{title}",
    removedMany: "{count} 本を外しました。", undo: "元に戻す",
    firstTitle: "一覧は空です", firstText: "「履歴をスキャン」を押すと、YouTube の履歴全体を読み取り、見終わっていない動画をすべて表示します。",
    noneText: "履歴に見終わっていない動画はありません。", noMatch: "一致する動画はありません。",
    export: "バックアップを保存", import: "バックアップを読み込む", imported: "バックアップから {count} 本を追加しました。",
    importFailed: "有効なバックアップファイルではありません。", reset: "すべてのデータを削除",
    barsKept: "視聴した動画 {count} 本の進行バーを保存しています。",
    resetText: "この拡張機能に保存された一覧、進行バー、設定を削除しますか？YouTube 側で消えたバーは元に戻せません。YouTube の履歴には影響しません。", cancel: "キャンセル", delete: "削除",
    privacy: "一覧はこのブラウザ内にのみ保存されます。", failed: "うまくいきませんでした。もう一度お試しください。"
  }
};

export let language = "en";

export function useLanguage(saved) {
  const preferred = [saved, ...navigator.languages.map((tag) => tag.slice(0, 2))];
  language = preferred.find((tag) => Object.hasOwn(dictionaries, tag)) || "en";
}

// Numbers are formatted for the language. {count} also selects the plural form.
export function t(key, values = {}) {
  let text = dictionaries[language][key];
  if (typeof text === "object") text = text[new Intl.PluralRules(language).select(values.count)] || text.other;
  return text.replace(/\{(\w+)\}/g, (_, name) =>
    typeof values[name] === "number" ? values[name].toLocaleString(language) : values[name]);
}

function unit(value, name, digits = 0) {
  return new Intl.NumberFormat(language, { style: "unit", unit: name, unitDisplay: "short", maximumFractionDigits: digits }).format(value);
}

export function formatDuration(seconds) {
  if (seconds < 60) return unit(Math.max(1, Math.round(seconds)), "second", 0);
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return unit(minutes, "minute");
  const hours = Math.floor(minutes / 60);
  return minutes % 60 && hours < 24 ? `${unit(hours, "hour")} ${unit(minutes % 60, "minute")}` : unit(hours, "hour");
}

export function formatAgo(time) {
  const minutes = Math.round((Date.now() - time) / 60000);
  if (minutes < 1) return t("now");
  const [value, name] = minutes < 60 ? [minutes, "minute"] : minutes < 1440 ? [Math.round(minutes / 60), "hour"] : [Math.round(minutes / 1440), "day"];
  return new Intl.RelativeTimeFormat(language, { numeric: "auto" }).format(-value, name);
}
