// Page text for the Nexus console, in the user's language. Two catalogs (Chinese, English); a locale this file does not
// know falls back to English, and "no locale at all" to Chinese (the plugin's home language). Identifiers the system
// itself defines (task statuses, risk tiers, RPC names, ids) are never translated: they are what the model and the logs
// say. Plain functions, no node or DOM imports, so the HTTP page and the browser module share it.
import { COMMITMENT_MESSAGES } from "./i18n-commitment.js";
import { CONNECTION_MESSAGES } from "./i18n-connections.js";
import { DASHBOARD_MESSAGES } from "./i18n-dashboard.js";
import { FOLLOW_MESSAGES } from "./i18n-follow.js";
import { GOAL_MESSAGES } from "./i18n-goals.js";
import { PEOPLE_FIX_MESSAGES } from "./i18n-people-fix.js";
import { PEOPLE_HINT_MESSAGES } from "./i18n-people-hints.js";
import { PEOPLE_SPLIT_MESSAGES } from "./i18n-people-split.js";
import { PEOPLE_MESSAGES } from "./i18n-people.js";
import { SHARE_MESSAGES } from "./i18n-shares.js";
import { WORK_MESSAGES } from "./i18n-work.js";

export type Lang = "zh" | "en";
export const DEFAULT_LANG: Lang = "zh";

/** `{name}` placeholders are filled from `vars`; the zh text is first, the en text second. */
const CATALOG = {
  ...SHARE_MESSAGES,
  // Navigation and page chrome
  "nav.tasks": ["事项", "Tasks"],
  "nav.preferences": ["偏好", "Preferences"],
  "nav.receipts": ["清除回执", "Purge receipts"],
  "nav.refresh": ["刷新", "Refresh"],
  // The destinations of the host's left rail. The host has a People page of its own: ours lists the people a commitment
  // can point at, and is called Collaboration so the two are never read as the same thing.
  "nav.rail.works": ["任务工作台", "Task workbench"],
  "nav.rail.people": ["协作关系", "Collaboration"],
  "nav.rail.library": ["资料库", "Library"],
  "nav.rail.connections": ["应用与连接", "Apps & connections"],
  ...CONNECTION_MESSAGES,
  "page.connecting": ["正在连接网关…", "Connecting to the gateway…"],
  "page.loadFailed": ["Ask Pepio 读取失败：{message}", "Ask Pepio could not load: {message}"],
  "title.tasks": ["事项", "Tasks"],
  "title.task": ["事项 {id}", "Task {id}"],
  "title.preferences": ["偏好", "Preferences"],
  "title.receipts": ["清除回执", "Purge receipts"],
  "title.httpTasks": ["Ask Pepio 事项", "Ask Pepio tasks"],
  "title.httpTask": ["Ask Pepio 事项 {id}", "Ask Pepio task {id}"],
  "title.httpPreferences": ["Ask Pepio 偏好", "Ask Pepio preferences"],
  "title.httpReceipts": ["Ask Pepio 清除回执", "Ask Pepio purge receipts"],

  // Task list
  "list.empty": ["还没有事项。", "No tasks yet."],
  "list.noMatch": ["没有符合条件的事项。", "No tasks match."],
  "list.clear": ["清除筛选", "Clear filters"],
  "list.pending": ["{n} 待决策", "{n} pending"],
  "col.created": ["创建（{zone}）", "Created ({zone})"],
  "col.updated": ["更新（{zone}）", "Updated ({zone})"],
  "pager.summary": [
    "共 {total} 条，第 {first}–{last} 条（第 {page} / {pages} 页）",
    "{total} in total, showing {first}–{last} (page {page} of {pages})",
  ],
  "pager.first": ["« 首页", "« First"],
  "pager.prev": ["‹ 上一页", "‹ Previous"],
  "pager.next": ["下一页 ›", "Next ›"],
  "pager.last": ["末页 »", "Last »"],

  // Filter bar
  "f.id": ["编号", "ID"],
  "f.title": ["标题", "Title"],
  "f.keyword": ["关键字", "Keyword"],
  "f.status": ["状态", "Status"],
  "f.from": ["创建自", "Created from"],
  "f.to": ["至", "to"],
  "f.size": ["每页", "Per page"],
  "f.id.ph": ["如 T89A", "e.g. T89A"],
  "f.title.ph": ["标题包含", "title contains"],
  "f.keyword.ph": [
    "标题 / 目标 / 摘要 / 要素，空格分隔",
    "title / goal / summary / entities, space-separated",
  ],
  "f.date.ph": ["YYYY-MM-DD HH:mm", "YYYY-MM-DD HH:mm"],
  "f.timeFormat": [
    "时间格式应为 YYYY-MM-DD 或 YYYY-MM-DD HH:mm（本地时间）。",
    "Time must look like YYYY-MM-DD or YYYY-MM-DD HH:mm (local time).",
  ],
  "f.sizeOption": ["{n} 条", "{n}"],
  "f.apply": ["筛选", "Filter"],
  "f.reset": ["重置", "Reset"],
  "f.presets": ["创建时间（{zone} 本地时间）：", "Created ({zone} local time): "],
  "preset.today": ["今天", "Today"],
  "preset.7d": ["近 7 天", "Last 7 days"],
  "preset.30d": ["近 30 天", "Last 30 days"],

  // Task detail
  "detail.back": ["← 事项", "← Tasks"],
  "detail.meta": [
    "{kind} · 版本 {revision} · 风险上限 {risk} · 更新 {updated}",
    "{kind} · revision {revision} · risk ceiling {risk} · updated {updated}",
  ],
  "sec.goal": ["目标", "Goal"],
  "sec.entities": ["要素", "Entities"],
  "sec.pending": ["待决策", "Pending decisions"],
  "sec.resolved": ["已处理的决策", "Resolved decisions"],
  "sec.executions": ["执行", "Executions"],
  "sec.claims": ["声明（claim）", "Claims"],
  "sec.watches": ["回检（watch）", "Watches"],
  "sec.evidence": ["证据", "Evidence"],
  "sec.steps": ["步骤日志", "Step log"],
  "sec.tasks": ["事项", "Tasks"],
  "sec.preferences": ["偏好", "Preferences"],
  "hint.decisionReadOnly": [
    "在这里只能查看。批准或拒绝请在控制台调用 {code}（需要 operator.write）。",
    "View only here. To approve or deny, call {code} from the console (needs operator.write).",
  ],
  "hint.evidence": [
    "这里不显示证据内容；读取原文需要经 {handle} / {read}。",
    "Evidence content is not shown here; reading the original goes through {handle} / {read}.",
  ],
  "hint.evidencePreview": [
    "列表只显示元数据。有原文的证据可点「查看原文」预览文本（有大小上限）；完整读取经 {handle} / {read}。",
    'The list shows metadata only. Evidence with stored bytes has a "View original" button that previews text (size-limited); a full read goes through {handle} / {read}.',
  ],
  "table.empty": ["没有记录。", "No records."],
  "col.id": ["编号", "ID"],
  "col.question": ["问题", "Question"],
  "col.type": ["类型", "Type"],
  "col.risk": ["风险", "Risk"],
  "col.deadline": ["截止", "Deadline"],
  "col.actions": ["操作", "Actions"],
  "col.result": ["结果", "Result"],
  "col.source": ["来源", "Source"],
  "col.time": ["时间", "Time"],
  "col.action": ["动作", "Action"],
  "col.status": ["状态", "Status"],
  "col.attempts": ["尝试", "Attempts"],
  "col.subject": ["对象", "Subject"],
  "col.predicate": ["谓词", "Predicate"],
  "col.required": ["完成条件", "Required for completion"],
  "col.condition": ["条件", "Condition"],
  "col.checked": ["已查/上限", "Checked / max"],
  "col.nextCheck": ["下次检查", "Next check"],
  "col.claim": ["声明", "Claim"],
  "col.size": ["大小", "Size"],
  "col.classification": ["密级", "Classification"],
  "col.sourceGroup": ["来源组", "Source group"],
  "col.bytes": ["字节", "Bytes"],
  "col.linked": ["挂到", "Linked to"],
  "col.kind": ["类型", "Type"],
  "col.seq": ["#", "#"],
  "col.updatedAt": ["更新", "Updated"],
  "col.createdAt": ["创建", "Created"],
  "col.startedAt": ["开始", "Started"],
  "col.endedAt": ["结束", "Ended"],
  "col.title": ["标题", "Title"],
  "col.detail": ["说明", "Detail"],
  "bytes.stored": ["在库", "stored"],
  "col.original": ["原文", "Original"],
  "btn.viewOriginal": ["查看原文", "View original"],
  "btn.close": ["关闭", "Close"],
  "ev.title": ["证据原文 {id}", "Evidence original {id}"],
  "ev.loading": ["正在读取……", "Reading…"],
  "ev.kind": ["类型", "Kind"],
  "ev.size": ["大小", "Size"],
  "ev.truncated": [
    "只显示前 {shown} 字节，共 {total} 字节。",
    "Showing the first {shown} of {total} bytes.",
  ],
  "ev.empty": ["（空内容）", "(empty)"],
  "ev.notText": [
    "内容不是文本，这里不预览。",
    "The content is not text, so it is not previewed here.",
  ],
  "ev.noBytes": [
    "这条证据没有原文（只有元数据，或原文已被清除）。",
    "This evidence has no stored bytes (metadata only, or the bytes were purged).",
  ],
  "ev.expired": [
    "读取句柄已过期或证据已变化，请关闭后重试。",
    "The read handle expired or the evidence changed; close this and try again.",
  ],
  "bytes.none": ["无", "none"],
  "btn.reviewDecide": ["查看并决定", "Review and decide"],
  "btn.cancel": ["取消", "Cancel"],
  "btn.newPreference": ["新增偏好", "New preference"],
  "btn.edit": ["编辑", "Edit"],
  "btn.delete": ["删除", "Delete"],

  // Files (the personal file vault tab)
  "nav.files": ["文件", "Files"],
  "title.files": ["文件", "Files"],
  "files.tab.all": ["全部", "All"],
  "files.tab.inbox": ["收件", "Inbox"],
  "files.tab.vault": ["文档库", "Library"],
  "files.tab.deliverable": ["产出", "Deliverables"],
  "files.tab.trash": ["回收站", "Trash"],
  "files.tab.damaged": ["已损坏", "Damaged"],
  "files.empty": ["这里还没有文件。", "No files here."],
  "files.usage": [
    "共 {files} 个文件，占用 {used}，写入中预留 {reserved}。",
    "{files} files, {used} stored, {reserved} reserved by writes in progress.",
  ],
  // Said on the inbox tab only: a file waiting there is not on a clock, and the page should say so rather than let the user
  // assume otherwise.
  "files.inbox.keep": [
    "收件箱不会自动清理，整理或删除都由你决定。",
    "Nothing in the inbox expires on its own: you decide when to sort or delete it.",
  ],
  "files.shown": ["只显示前 {shown} 个，共 {total} 个。", "Showing the first {shown} of {total}."],
  "files.hintActions": [
    "文件只保存在这台电脑上。可以上传文件，或从下载、文稿等已允许的文件夹导入。标为敏感的文件不会提供给 Agent。",
    "Files stay on this computer. Upload a file, or import one from an allowed folder such as Downloads or Documents. Files marked sensitive are never offered to the Agent.",
  ],
  "files.hintReadOnly": [
    "当前连接没有写权限，只能查看文件列表。",
    "This connection cannot write, so the file list is view-only.",
  ],
  "btn.upload": ["上传文件", "Upload a file"],
  "btn.importPath": ["从本机路径导入", "Import from a path"],
  "btn.details": ["详情", "Details"],
  "btn.download": ["下载", "Download"],
  "btn.searchContent": ["搜索内容", "Search content"],
  "files.f.name": ["文件名", "File name"],
  "files.f.name.ph": ["搜索文件名", "Search by name"],
  "files.f.apply": ["搜索", "Search"],
  "files.f.kind": ["类型", "Type"],
  "files.f.kind.all": ["所有类型", "All types"],
  "files.kind.text": ["文本", "Text"],
  "files.kind.image": ["图片", "Images"],
  "files.kind.pdf": ["PDF", "PDF"],
  "files.kind.office": ["办公文档", "Office documents"],
  "files.kind.other": ["其他", "Other"],
  "files.f.fav": ["收藏", "Favorites"],
  "files.f.fav.all": ["全部", "All"],
  "files.f.fav.only": ["仅收藏", "Favorites only"],
  "files.f.sens": ["敏感", "Sensitivity"],
  "files.f.sens.all": ["全部", "All"],
  "files.f.sens.sensitive": ["仅敏感", "Sensitive only"],
  "files.f.sens.normal": ["仅非敏感", "Not sensitive"],
  "files.noMatch": ["没有符合条件的文件。", "No files match."],
  // Why a file's text could not be extracted, by failure code (the server's own message is English only).
  "files.fc.unsupported_type": [
    "这种文件类型暂不支持提取文字。",
    "Text extraction is not supported for this file type.",
  ],
  "files.fc.too_large": [
    "文件超过了提取大小上限（可用 vaultExtractMaxBytes 调整）。",
    "The file is larger than the extraction size limit (adjustable with vaultExtractMaxBytes).",
  ],
  "files.fc.binary_content": [
    "文件含有二进制内容，不是文本。",
    "The file contains binary data, not text.",
  ],
  "files.fc.undecodable": ["无法识别文件的文字编码。", "The text encoding is not recognised."],
  "files.fc.bytes_missing": ["文件的存储内容缺失。", "The stored bytes are missing."],
  "files.fc.extract_error": ["提取过程出错，可稍后重试。", "Extraction failed; try again later."],
  "files.fc.truncated": [
    "文字太长，只提取了开头部分。",
    "The text is long; only the beginning was extracted.",
  ],
  "files.col.name": ["名称", "Name"],
  "files.col.folder": ["文件夹", "Folder"],
  "files.col.type": ["类型", "Type"],
  "files.col.size": ["大小", "Size"],
  "files.col.source": ["来源", "Source"],
  "files.col.state": ["状态", "State"],
  // Where a file came from (VaultFileRecord.source). `chat` is a file that arrived with a conversation.
  "files.src.upload": ["本机上传", "Uploaded"],
  "files.src.local_import": ["本机路径导入", "Imported from a path"],
  "files.src.chat": ["来自对话", "From a chat"],
  "files.src.email": ["来自邮件", "From email"],
  "files.src.mobile": ["来自手机", "From a phone"],
  "files.src.task_output": ["任务产出", "Produced by a task"],
  "files.col.text": ["文本", "Text"],
  "files.tx.ready": ["可搜索", "Searchable"],
  "files.tx.partial": ["可搜索（仅开头）", "Searchable (beginning only)"],
  "files.tx.pending": ["处理中", "Processing"],
  "files.tx.failed": ["提取失败", "Extraction failed"],
  "files.tx.rejected": ["不支持", "Not supported"],
  "files.tx.skipped": ["正文搜索受限", "Content search unavailable"],
  "files.tx.none": ["尚未处理", "Not processed yet"],
  "files.d.text": ["文本提取", "Text extraction"],
  "files.d.ref": ["引用码", "Reference code"],
  "files.d.refHint": [
    "在对话里写下这个引用码，Agent 就知道你指的是哪个文件（它只能看到名称和基本信息，看不到内容）。",
    "Write this code in a chat message so the Agent knows which file you mean (it sees the name and basic details only, never the contents).",
  ],
  "files.d.textFail": ["原因：{reason}（{code}）", "Reason: {reason} ({code})"],
  "files.act.retryExtract": ["重试提取", "Retry extraction"],
  "files.done.retryExtract": [
    "已重新排队提取文件 {id}。",
    "Queued file {id} for extraction again.",
  ],
  "files.pv.extracted": [
    "以下是提取出的文本（第 {page} / {pages} 页）。",
    "Extracted text (page {page} of {pages}).",
  ],
  "files.sr.title": ["按内容搜索文件", "Search files by content"],
  "files.sr.query": ["关键词", "Words"],
  "files.sr.placeholder": ["例如 发票 或 budget review", "e.g. invoice or budget review"],
  "files.sr.go": ["搜索", "Search"],
  "files.sr.searching": ["正在搜索……", "Searching…"],
  "files.sr.none": ["没有文件的内容匹配。", "No file's content matches."],
  "files.sr.found": ["找到 {n} 个文件。", "Found {n} file(s)."],
  "files.sr.notSearchable": [
    "另有 {n} 个文件暂时不能按内容搜索（处理中 {pending}、提取失败 {failed}、类型不支持 {unsupported}），所以“没找到”不代表内容里没有。",
    "{n} more file(s) cannot be searched by content yet (processing {pending}, failed {failed}, unsupported type {unsupported}), so “no match” does not mean the words are absent.",
  ],
  "files.sr.hint": [
    "只能搜索文本类文件（txt、md、csv、json、html、代码）。敏感文件及与敏感内容相同的副本不参与正文搜索。可按文件名查找并查看限制提示。Agent 只会知道哪些文件命中，看不到内容。",
    "Only text files (txt, md, csv, json, html, code) are searched. Sensitive files and identical copies are excluded from content search. Search by file name to check restrictions. The Agent only learns which files match, never what they say.",
  ],
  "files.st.active": ["正常", "Active"],
  "files.st.trashed": ["在回收站", "In trash"],
  "files.st.purging": ["清除中", "Purging"],
  "files.st.damaged": ["已损坏", "Damaged"],
  "files.tag.sensitive": ["敏感", "Sensitive"],
  "files.tag.pinned": ["置顶", "Pinned"],
  "files.tag.favorite": ["收藏", "Favorite"],
  "files.coll.inbox": ["收件", "Inbox"],
  "files.coll.vault": ["文档库", "Library"],
  "files.coll.deliverable": ["产出", "Deliverable"],
  "files.gone": ["文件已不存在，请刷新。", "File no longer exists. Refresh the list."],
  "files.d.title": ["文件 {id}", "File {id}"],
  "files.d.name": ["名称", "Name"],
  "files.d.folder": ["文件夹", "Folder"],
  "files.d.where": ["位置", "Where"],
  "files.d.type": ["类型", "Type"],
  "files.d.size": ["大小", "Size"],
  // The Library destination of the host's left rail (list pane + detail pane, like the prototype).
  "files.count": ["共 {n} 个文件", "{n} files"],
  "files.d.pick": [
    "从左侧选一个文件，查看它的来源、版本和关联。",
    "Pick a file on the left to see where it came from and what it is linked to.",
  ],
  "files.d.about": ["文件信息", "About this file"],
  "files.d.updatedOn": ["更新于 {date}", "Updated {date}"],
  "files.d.manage": ["更多操作", "More actions"],
  "files.d.manageHint": [
    "重命名、移动、固定、替换内容和删除都在「更多操作」里。",
    "Renaming, moving, pinning, replacing and deleting live under “More actions”.",
  ],
  "files.d.source": ["来源", "Source"],
  "files.d.created": ["导入时间", "Imported"],
  "files.d.updated": ["更新时间", "Updated"],
  "files.d.expires": ["到期", "Expires"],
  "files.d.versions": ["版本数", "Versions"],
  "files.d.sensitivity": ["敏感级别", "Sensitivity"],
  "files.act.keep": ["保留", "Keep"],
  "files.act.discard": ["丢弃", "Discard"],
  "files.act.trash": ["移入回收站", "Move to trash"],
  "files.act.restore": ["恢复", "Restore"],
  "files.act.pin": ["置顶", "Pin"],
  "files.act.unpin": ["取消置顶", "Unpin"],
  "files.act.favorite": ["收藏", "Add to favorites"],
  "files.act.unfavorite": ["取消收藏", "Remove from favorites"],
  "files.done.favorite": ["已更新文件 {id} 的收藏。", "Updated the favorite mark of file {id}."],
  "files.dl.start": ["正在下载 {name}……", "Downloading {name}…"],
  "files.dl.progress": [
    "正在下载 {name}（{done} / {total}）",
    "Downloading {name} ({done} of {total})",
  ],
  "files.dl.done": [
    "已下载 {name}（{size}）。如果没看到文件，请查看浏览器或应用的下载位置。",
    "Downloaded {name} ({size}). If nothing appeared, check where your browser or app saves downloads.",
  ],
  "files.dl.tooBig": [
    "这个文件（{size}）超过了网页下载的上限（{max}），请改用其他方式取出。",
    "This file ({size}) is over the download limit of the page ({max}); take it out another way.",
  ],
  "files.dl.mismatch": [
    "文件完整性校验失败，未保存文件。请重试。",
    "File verification failed. Nothing was saved. Please try again.",
  ],
  "files.dl.failed": ["下载失败：{message}", "Download failed: {message}"],
  "files.dl.busy": ["这个文件正在下载。", "This file is already downloading."],
  "files.d.versionsHead": ["版本", "Versions"],
  "files.d.versionsCount": ["共 {n} 个版本", "{n} versions in all"],
  "files.act.moreVersions": ["更多版本（{n}）", "More versions ({n})"],
  "files.v.title": ["文件 {id} 的版本", "Versions of file {id}"],
  "files.v.loading": ["正在读取版本……", "Reading the versions…"],
  "files.v.empty": ["没有版本记录。", "No version records."],
  "files.v.seq": ["版本 {seq}", "Version {seq}"],
  "files.v.current": ["当前", "Current"],
  "files.v.details": ["详情", "Details"],
  "files.v.hide": ["收起", "Hide"],
  "files.v.back": ["返回文件详情", "Back to the file"],
  "files.v.object": ["存储对象", "Stored object"],
  "files.d.linksHead": ["关联", "Links"],
  "files.l.empty": [
    "还没有任务把这个文件作为证据使用。",
    "No task uses this file as evidence yet.",
  ],
  "files.l.meta": [
    "任务 {task} · {status} · 证据 {evidence} · {when}",
    "Task {task} · {status} · evidence {evidence} · {when}",
  ],
  "files.l.claims": ["支持的论断：{claims}", "Claims: {claims}"],
  "files.l.noBytes": ["证据的原件已清理", "the evidence copy was removed"],
  "files.l.more": ["还有 {n} 条关联没有显示。", "{n} more links are not shown."],
  "files.act.markSensitive": ["标为敏感", "Mark sensitive"],
  "files.act.markNormal": ["标为普通", "Mark normal"],
  "files.act.save": ["保存名称和文件夹", "Save name and folder"],
  "files.act.purge": ["永久清除", "Purge permanently"],
  "files.done.keep": ["已保留文件 {id}。", "Kept file {id}."],
  "files.done.discard": ["已丢弃文件 {id}。", "Discarded file {id}."],
  "files.done.trash": ["已把文件 {id} 移入回收站。", "Moved file {id} to the trash."],
  "files.done.restore": ["已恢复文件 {id}。", "Restored file {id}."],
  "files.done.pin": ["已更新文件 {id} 的置顶。", "Updated the pin of file {id}."],
  "files.done.sensitivity": [
    "已更新文件 {id} 的敏感级别。",
    "Updated the sensitivity of file {id}.",
  ],
  "files.done.edit": ["已保存文件 {id}。", "Saved file {id}."],
  "files.done.purge": ["已永久清除文件 {id}。", "Purged file {id}."],
  "files.done.purgePending": [
    "文件 {id} 的清除已记录，还有 {n} 项没有确认完成，会在下次维护时继续。",
    "The purge of file {id} is recorded; {n} item(s) are not confirmed yet and will continue at the next maintenance pass.",
  ],
  "files.purge.ack": [
    "我明白：永久清除后无法恢复，文件内容和索引会被删除。",
    "I understand: a permanent purge cannot be undone and removes the file's content and index.",
  ],
  "files.purge.note": [
    "只保证资料库内已清除；你自己的备份、云同步和快照里的副本不受影响。",
    "This only guarantees the file is gone from the vault; copies in your own backups, cloud sync or snapshots are not touched.",
  ],
  "files.sensitiveNote": [
    "敏感文件：预览只在这里显示，不会提供给 Agent。",
    "Sensitive file: the preview is shown only here and is never offered to the Agent.",
  ],
  "files.pv.loading": ["正在读取预览……", "Reading the preview…"],
  "files.pv.notText": [
    "不是文本文件，这里不预览。",
    "This is not a text file, so it is not previewed here.",
  ],
  "files.up.title": ["上传文件", "Upload a file"],
  "files.up.pick": ["文件", "File"],
  "files.up.folder": ["文件夹（可选）", "Folder (optional)"],
  "files.up.empty": [
    "文件为空（0 B），请重新选择有内容的文件。",
    "This file is empty (0 B). Choose a non-empty file.",
  ],
  "files.up.tooBig": [
    "文件超过 {max} 字节，请改用“从本机路径导入”。",
    "The file is larger than {max} bytes; use “Import from a path” instead.",
  ],
  "files.up.send": ["上传", "Upload"],
  "files.up.done": ["已上传 {name}。", "Uploaded {name}."],
  "files.up.dedup": [
    "已上传 {name}（内容与库里已有文件相同，共用同一份存储）。",
    "Uploaded {name} (identical to a file already in the vault, so the storage is shared).",
  ],
  "files.act.replace": ["替换内容", "Replace content"],
  "files.rp.title": ["替换文件 {id} 的内容", "Replace the content of file {id}"],
  "files.rp.pick": ["新内容", "New content"],
  "files.rp.hint": [
    "新内容会成为最新版本，旧内容留作历史版本（最多保留 {keep} 个，更早的会被清理）。名称、文件夹、收藏、置顶和敏感标记不变。",
    "The new content becomes the latest version and the old content stays as a history version (up to {keep} are kept; older ones are cleaned up). Name, folder, favorite, pin and sensitivity stay.",
  ],
  "files.rp.tooBig": [
    "新内容超过 {max} 字节，暂不支持替换这么大的内容。",
    "The new content is larger than {max} bytes; replacing with something that large is not supported yet.",
  ],
  "files.rp.send": ["替换", "Replace"],
  "files.rp.done": [
    "已替换 {name} 的内容，现在是版本 {seq}。",
    "Replaced the content of {name}; it is now version {seq}.",
  ],
  "files.rp.same": [
    "新内容和当前内容相同，没有产生新版本。",
    "The new content is the same as the current one, so no version was added.",
  ],
  "files.v.restore": ["恢复为此版本", "Restore this version"],
  "files.v.restoring": ["正在恢复……", "Restoring…"],
  "files.v.restored": [
    "已把版本 {seq} 的内容恢复为最新版本（版本 {now}）。",
    "Restored the content of version {seq} as the latest version (version {now}).",
  ],
  "files.v.restoreSame": [
    "这个版本已经是当前内容。",
    "That version is already the current content.",
  ],
  "files.v.restoreFailed": ["恢复失败：{message}", "Restore failed: {message}"],
  "files.v.keepNote": [
    "最多保留 {keep} 个版本；恢复或替换后，更早的版本会被清理。",
    "Up to {keep} versions are kept; after a restore or replace the oldest ones are cleaned up.",
  ],
  "files.imp.title": ["从本机路径导入", "Import from a path"],
  "files.imp.path": ["路径", "Path"],
  "files.imp.placeholder": ["例如 ~/Downloads/invoice.pdf", "e.g. ~/Downloads/invoice.pdf"],
  "files.imp.note": [
    "只能导入已配置文件夹里的普通文件，并复制一份到资料库。密钥目录、系统目录和 Ask Pepio 状态目录会被拒绝。",
    "Only regular files inside the configured folders can be imported, and the file is copied into the vault. Credential folders, system folders and the Ask Pepio state folder are refused.",
  ],
  "files.imp.send": ["导入", "Import"],
  "files.imp.outside": [
    "该文件不在允许导入的文件夹内。请移动文件或使用上传文件。",
    "This file is outside the allowed folders. Move it to an allowed folder or use Upload file.",
  ],
  "files.imp.refused": ["导入被拒绝：{reason}", "Import refused: {reason}"],
  "files.imp.done": ["已导入 {name}。", "Imported {name}."],

  // Preferences and receipts
  "pref.hintActions": [
    "偏好只改变默认选项，不构成授权。在这里新增或修改的偏好会记为你亲自声明（stated）。",
    "A preference only changes the defaults and grants nothing. Preferences you add or edit here are recorded as stated by you.",
  ],
  "pref.hintReadOnly": [
    "偏好只改变默认选项，不构成授权。修改或删除请调用 {set} / {del}。",
    "A preference only changes the defaults and grants nothing. To change or delete one, call {set} / {del}.",
  ],
  "col.scope": ["范围", "Scope"],
  "col.key": ["键", "Key"],
  "col.value": ["值", "Value"],
  "col.confidence": ["置信度", "Confidence"],
  "col.revision": ["版本", "Revision"],
  "receipts.note": [
    "这里只记录你主动执行过的彻底清除（nexus.task.purge / nexus.preference.purge）。回执证明清除确实发生过，但只保留哈希和数量，不保留内容；被清除的内容无法恢复。没有执行过彻底清除时这里是空的。",
    "This lists only the hard purges you ran yourself (nexus.task.purge / nexus.preference.purge). A receipt proves a purge happened but keeps only hashes and counts, never the content, and purged content cannot be recovered. It stays empty until you run a hard purge.",
  ],
  "col.receipt": ["回执", "Receipt"],
  "col.task": ["事项", "Task"],
  "col.claimEvents": ["声明事件", "Claim events"],
  "col.evidenceCount": ["证据", "Evidence"],
  "col.ledgerHead": ["链尾摘要", "Ledger head digest"],
  "col.keyHash": ["键哈希", "Key hash"],
  "col.revisionCount": ["历史条数", "Revisions"],

  // Dialogs: shared
  "dlg.approve": ["批准", "Approve"],
  "dlg.deny": ["拒绝", "Deny"],
  "dlg.save": ["保存", "Save"],
  "dlg.task": ["事项", "Task"],
  "dlg.question": ["问题", "Question"],
  "dlg.type": ["类型", "Type"],
  "dlg.risk": ["风险", "Risk"],
  "dlg.deadline": ["截止", "Deadline"],
  "dlg.facts": ["事实", "Facts"],
  "dlg.options": ["选项", "Options"],
  "dlg.scope": ["范围", "Scope"],
  "dlg.key": ["键", "Key"],
  "dlg.value": ["值", "Value"],
  "dlg.source": ["来源", "Source"],
  "dlg.condition": ["条件", "Condition"],
  "dlg.status": ["状态", "Status"],

  // Decision dialog
  "decision.title": ["处理待决策 {id}", "Resolve decision {id}"],
  "decision.gone": [
    "{id} 已不在待决策列表里，已刷新。",
    "{id} is no longer pending; the page was refreshed.",
  ],
  "decision.which": ["批准哪个动作", "Action to approve"],
  "decision.choose": ["请选择…", "Choose…"],
  "decision.ack": [
    "这是 {risk} 决策：我已核对上面的动作和影响，同意授权。",
    "This is an {risk} decision: I have checked the action and its effects above and I authorize it.",
  ],
  "decision.warn": [
    "批准会产生真实授权；拒绝是终局，Agent 不会再就同一件事重复询问。",
    "Approving grants real authority. Denying is final: the agent will not ask again about the same thing.",
  ],
  "resolve.approved": ["已批准 {id}。", "Approved {id}."],
  "resolve.approvedReady": [
    "已批准 {id}（执行 {exec} 已就绪，等 Agent 提交）。",
    "Approved {id} (execution {exec} is ready; waiting for the agent to commit it).",
  ],
  "resolve.denied": ["已拒绝 {id}。", "Denied {id}."],
  "resolve.already": [
    "{id} 已经被处理过，没有再次改变。",
    "{id} was already resolved; nothing changed.",
  ],
  "resolve.superseded": [
    "{id} 已失效：{reason}。请看最新的待决策。",
    "{id} is no longer valid: {reason}. See the latest pending decisions.",
  ],
  "resolve.supersededReason": ["事项已变化", "the task changed"],
  "resolve.expired": ["{id} 已过期。", "{id} has expired."],
  "resolve.unsupported": [
    "当前配置不支持这类决策的效果，未批准。",
    "This configuration does not support the effect of this decision; it was not approved.",
  ],
  "resolve.applyFailed": [
    "批准没有生效：{message}。",
    "The approval did not take effect: {message}.",
  ],
  "resolve.applyFailedMessage": ["效果应用失败", "the effect could not be applied"],
  "resolve.unexpected": ["意外的返回：{outcome}。", "Unexpected reply: {outcome}."],
  "resolve.none": ["无", "none"],

  // Watch dialog
  "watch.gone": [
    "{id} 已不在回检列表里，已刷新。",
    "{id} is no longer in the watch list; the page was refreshed.",
  ],
  "watch.title": ["取消回检 {id}", "Cancel watch {id}"],
  "watch.cancel": ["取消回检", "Cancel watch"],
  "watch.cancelled": ["已取消回检 {id}。", "Cancelled watch {id}."],
  "watch.state": ["{status}（已查 {attempts}/{max}）", "{status} (checked {attempts}/{max})"],
  "watch.note": [
    "取消后不再回检，对应的定时任务会被删除。",
    "Once cancelled it is no longer checked, and its scheduled job is removed.",
  ],

  // Claim retract dialog
  "claim.retract.btn": ["撤回", "Retract"],
  "claim.retract.title": ["撤回声明 {id}", "Retract claim {id}"],
  "claim.retract.confirm": ["确认撤回", "Retract claim"],
  "claim.retract.done": [
    "已撤回声明 {id}，它现在显示为被反驳。",
    "Retracted claim {id}; it now shows as refuted.",
  ],
  "claim.retract.already": ["声明 {id} 之前已经撤回过。", "Claim {id} was already retracted."],
  "claim.retract.gone": [
    "{id} 已不在声明列表里，已刷新。",
    "{id} is no longer in the claim list; the page was refreshed.",
  ],
  "claim.retract.reason": ["用户在控制台撤回", "Retracted by the user in the console"],
  "claim.retract.note": [
    "撤回不可恢复：声明会变为“被反驳”，引用它的目标度量不再计入“已达到”。证据和事项本身不受影响。",
    "Retracting cannot be undone: the claim becomes refuted, and goal metrics that read it stop counting as reached. Evidence and the task itself are untouched.",
  ],

  // Preference dialogs
  "pref.gone": [
    "{id} 已不在偏好列表里，已刷新。",
    "{id} is no longer in the preference list; the page was refreshed.",
  ],
  "pref.deleteTitle": ["删除偏好", "Delete preference"],
  "pref.deleted": ["已删除偏好 {scope} / {key}。", "Deleted preference {scope} / {key}."],
  "pref.deleteNote": [
    "删除后这条偏好不再生效，历史修订保留；要彻底清除请用 nexus.preference.purge（operator.admin）。",
    "Once deleted the preference no longer applies, but its revision history is kept. To purge it completely use nexus.preference.purge (operator.admin).",
  ],
  "pref.editTitle": ["编辑偏好", "Edit preference"],
  "pref.newTitle": ["新增偏好", "New preference"],
  "pref.valueJson": ["值（JSON）", "Value (JSON)"],
  "pref.placeholder": ['例如 "简体中文" 或 {"seat":"aisle"}', 'e.g. "English" or {"seat":"aisle"}'],
  "pref.statedNote": [
    "保存后这条偏好的来源记为 stated（你亲自声明）。偏好只改变默认选项，不构成授权。",
    "Once saved, this preference is recorded as stated (declared by you). A preference only changes the defaults and grants nothing.",
  ],
  "pref.unchanged": ["值没有变化。", "The value did not change."],
  "pref.saved": [
    "已保存偏好 {scope} / {key}（{outcome}）。",
    "Saved preference {scope} / {key} ({outcome}).",
  ],
  "pref.onlyStated": [
    "只有你亲自声明（stated）的偏好可以在这里编辑，已刷新。",
    "Only preferences you declared yourself (stated) can be edited here; the page was refreshed.",
  ],
  "pref.badScope": [
    "范围只能是 global 或 domain:名称（小写字母、数字、._-）。",
    "Scope must be global or domain:name (lowercase letters, digits, ._-).",
  ],
  "pref.badKey": [
    "键需以小写字母或数字开头，只含小写字母、数字、._-，最长 64。",
    "Key must start with a lowercase letter or digit and use only lowercase letters, digits and ._-, up to 64 characters.",
  ],
  "pref.badJson": [
    "值必须是合法的 JSON（字符串要带引号）。",
    "The value must be valid JSON (strings need quotes).",
  ],
  "pref.tooLong": [
    "值太长（{bytes} 字节，上限 {max}）。",
    "The value is too long ({bytes} bytes, limit {max}).",
  ],
  // Goals page (i18n-goals.ts)
  ...GOAL_MESSAGES,
  // Dashboard, the rail's first destination (i18n-dashboard.ts)
  ...DASHBOARD_MESSAGES,
  // Work page (i18n-work.ts)
  ...WORK_MESSAGES,
  // Commitments block (i18n-commitment.ts)
  ...COMMITMENT_MESSAGES,
  // Follow-up block, plan dialogs and the review panel (i18n-follow.ts)
  ...FOLLOW_MESSAGES,
  // People page (i18n-people.ts)
  ...PEOPLE_MESSAGES,
  ...PEOPLE_FIX_MESSAGES,
  ...PEOPLE_HINT_MESSAGES,
  ...PEOPLE_SPLIT_MESSAGES,
} as const satisfies Record<string, readonly [string, string]>;

export type MsgKey = keyof typeof CATALOG;

/** Locale tag (`zh-CN`, `en-US`, `de`…) to a language we have text for. */
export function resolveLang(tag: string | null | undefined): Lang {
  const base = (tag ?? "").trim().toLowerCase();
  if (base === "") {
    return DEFAULT_LANG;
  }
  return base.startsWith("zh") ? "zh" : "en";
}

/** The best language in an Accept-Language header: the highest quality value we can serve, else the default. */
export function langFromAcceptLanguage(header: string | null | undefined): Lang {
  if (!header || header.trim() === "") {
    return DEFAULT_LANG;
  }
  const ranked = header
    .split(",")
    .map((part, index) => {
      const [tag = "", ...params] = part.trim().split(";");
      const q = Number(/q=([0-9.]+)/.exec(params.join(";"))?.[1] ?? "1");
      return { tag: tag.trim(), q: Number.isFinite(q) ? q : 0, index };
    })
    .filter((entry) => entry.tag !== "" && entry.tag !== "*" && entry.q > 0)
    .toSorted((a, b) => b.q - a.q || a.index - b.index);
  const first = ranked[0];
  return first ? resolveLang(first.tag) : DEFAULT_LANG;
}

function fill(
  template: string,
  vars: Record<string, string | number>,
  wrap: (text: string) => string,
  raw: boolean,
) {
  return template
    .split(/(\{\w+\})/)
    .map((part) => {
      const name = /^\{(\w+)\}$/.exec(part)?.[1];
      if (name === undefined || !(name in vars)) {
        return wrap(part);
      }
      return raw ? String(vars[name]) : wrap(String(vars[name]));
    })
    .join("");
}

/** Plain text with `{name}` placeholders filled. */
export function tr(lang: Lang, key: MsgKey, vars: Record<string, string | number> = {}): string {
  const entry = CATALOG[key];
  return fill(lang === "zh" ? entry[0] : entry[1], vars, (text) => text, false);
}

/**
 * HTML: the catalog text is escaped, and the values are inserted as given, so the caller passes already-safe markup
 * (an escaped string or a `<code>` element). A value is never taken from the catalog.
 */
export function trHtml(
  lang: Lang,
  key: MsgKey,
  escape: (text: string) => string,
  markup: Record<string, string> = {},
): string {
  const entry = CATALOG[key];
  return fill(lang === "zh" ? entry[0] : entry[1], markup, escape, true);
}

export function allMessageKeys(): MsgKey[] {
  return Object.keys(CATALOG) as MsgKey[];
}
