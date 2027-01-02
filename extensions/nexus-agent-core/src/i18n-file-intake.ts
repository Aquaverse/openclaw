export const FILE_INTAKE_MESSAGES = {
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
  "files.imp.notFound": [
    "找不到文件，请检查路径或确认文件是否已移动。",
    "File not found. Check the path or whether the file has moved.",
  ],
  "files.imp.absolute": ["请填写完整的文件路径。", "Enter the full path to the file."],
  "files.imp.forbidden": [
    "该位置受保护，无法导入。请选择其他文件。",
    "This location is protected. Choose another file.",
  ],
  "files.imp.regular": [
    "请选择普通文件，不能导入文件夹或设备。",
    "Choose a regular file, not a folder or device.",
  ],
  "files.imp.size": [
    "文件超过导入大小限制，请选择较小的文件。",
    "The file exceeds the import size limit. Choose a smaller file.",
  ],
  "files.imp.changed": [
    "文件在读取时发生变化，请等保存完成后重试。",
    "The file changed during import. Wait for it to finish saving and try again.",
  ],
  "files.imp.unreadable": [
    "无法读取文件，请检查文件权限后重试。",
    "Cannot read the file. Check its permissions and try again.",
  ],
  "files.imp.refused": [
    "无法导入，请检查文件路径和访问权限。",
    "Cannot import the file. Check its path and permissions.",
  ],
  "files.imp.done": ["已导入 {name}。", "Imported {name}."],
} as const;
