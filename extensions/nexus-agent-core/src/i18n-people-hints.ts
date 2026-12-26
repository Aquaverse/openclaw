// Page text of the W3c-3 hints (zh first, en second): "may repeat" commitments when merging, "may be the same person", the stop
// reason carried over from last time, and the helpers line / helper picker of the commitment dialogs. Merged into the catalog in i18n.ts.
export const PEOPLE_HINT_MESSAGES = {
  "pp.merge.dup": [
    "可能重复的承诺：“{a}”（{from}）和“{b}”（{name}）看起来是同一件事。合并后两条都会保留，合并后请自己看一下要不要取消其中一条。",
    "May repeat: “{a}” ({from}) and “{b}” ({name}) look like the same ask. Both stay after the merge; check afterwards whether to cancel one.",
  ],
  "pp.merge.dupMore": [
    "还有 {n} 对类似的承诺没有在这里列出。",
    "{n} more similar pairs are not listed here.",
  ],
  "pp.pend.jointMore": [
    "还有 {n} 条这样的承诺没有列在这里；分好上面的，剩下的会接着出现。",
    "{n} more like these are not listed here; decide the ones above and the rest will show.",
  ],
  "pp.row.joint": ["几个人一起 · 待分责", "several people · who answers?"],
  "pp.pend.tag": ["待确认的名字", "Name to confirm"],
  "pp.pend.sec": ["这个名字下的承诺", "Commitments under this name"],
  "pp.pend.cardsMore": [
    "还有 {n} 条未结案的承诺没有列在这里；处理好上面的，剩下的会接着出现。",
    "{n} more open commitments are not listed here; deal with the ones above and the rest will show.",
  ],
  "pp.pend.pick": [
    "从左边选一个名字，在这里处理它。",
    "Pick a name on the left to deal with it here.",
  ],
  "pp.same.chip": ["疑似重复", "May be a duplicate"],
  "pp.same.name": ["名字一样", "same name"],
  "pp.same.alias": ["别名重合", "shared alias"],
  "pp.same.contact": ["联系方式相同", "same contact"],
  "pp.same.note": [
    "“{name}”可能和这位是同一个人（{why}）。确认是同一个人的话，用上面的“合并到…”处理；确实是两个人就不用管，这只是提醒。",
    "“{name}” may be the same person as this one ({why}). If so, use “Merge into…” above; if they really are two people, ignore this: it is only a hint.",
  ],
  "pp.same.link": ["看看“{name}”", "Open “{name}”"],
  "pp.same.btn": ["不是同一个人", "Not the same person"],
  "pp.same.dlg": ["确认是两个人", "Confirm they are two people"],
  "pp.same.dlg.body": [
    "“{a}”和“{b}”是两个人。以后不再提醒这两条记录可能是同一个人。这不会改变任何名字、联系方式或承诺，之后可以撤销。",
    "“{a}” and “{b}” are two people. You will no longer be told these two records may be the same person. No name, contact or commitment changes, and you can take it back.",
  ],
  "pp.same.dlg.ok": ["确认是两个人", "They are two people"],
  "pp.same.notice": [
    "已记下：“{a}”和“{b}”是两个人，不再提醒。",
    "Noted: “{a}” and “{b}” are two people; no more reminders.",
  ],
  "pp.same.marked": ["已标记为不是同一个人：{name}", "Marked as not the same person: {name}"],
  "pp.same.undo": ["撤销", "Undo"],
  "pp.same.undone": [
    "已撤销，如果“{name}”仍然符合条件，提醒会重新出现。",
    "Undone; if “{name}” still matches, the reminder comes back.",
  ],
  "pp.dlg.off.prefill": [
    "原因里预填的是上次删除该联系人时写的，请按这次的情况修改。",
    "The reason is filled in from the last time this person was deleted; change it to fit this time.",
  ],
  "cm.imp.helpers": [
    "有 {n} 位协助的人（{names}）：这些协助记录会保留，不会被改动。",
    "{n} helpers ({names}): their records stay as they are.",
  ],
  "cm.f.helpers": ["协助的人（可选）", "People who help (optional)"],
  "cm.f.helperRole": ["协助的方式", "How they help"],
  "cm.notice.createdHelpers": [
    "已记录，并加了 {n} 位协助的人。",
    "Recorded, with {n} helpers added.",
  ],
  "cm.notice.createdHelpersPartial": [
    "已记录，但有 {n} 位协助的人没有加上（可以在承诺卡片的“协助的人”里再加）。",
    "Recorded, but {n} helpers could not be added (add them from the commitment’s “People who help”).",
  ],
} as const satisfies Record<string, readonly [string, string]>;
