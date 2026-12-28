import { createSignal, onSettled, Show, untrack } from "solid-js";
import { requestUserLogs, type UserLogAction } from "../../app/native-device-settings.ts";
import { SettingsToggle } from "../../components/solid/settings-ui.tsx";
import { getLocale } from "../../lib/reactive/i18n.ts";
import { useVisiblePoll } from "../../lib/reactive/visible-poll.ts";

export function UserLogControls() {
  const [enabled, setEnabled] = createSignal<boolean | null>(null);
  const [busy, setBusy] = createSignal(false);
  const [notice, setNotice] = createSignal("");
  const text = (en: string, zh: string) => (getLocale().startsWith("zh") ? zh : en);
  const label = () => text("Auto-upload logs", "自动上传日志");
  let disposed = false;
  async function request(action: UserLogAction) {
    if (disposed || untrack(busy)) {
      return;
    }
    setBusy(true);
    try {
      const status = await requestUserLogs(action, untrack(getLocale));
      if (disposed) {
        return;
      }
      setEnabled(status?.enabled ?? null);
      if (status?.deletionFailed) {
        setNotice(text("Upload off. Deletion failed. Retry.", "上传已关闭，删除失败，请重试。"));
      } else if (status?.deleted) {
        setNotice(text("Uploaded logs deleted.", "已删除上传的日志。"));
      } else if (status?.failed) {
        setNotice(text("Upload failed. Retrying automatically.", "上传失败，将自动重试。"));
      } else {
        setNotice("");
      }
    } catch {
      setNotice(text("Check your connection and retry.", "请检查连接后重试。"));
    } finally {
      setBusy(false);
    }
  }
  onSettled(() => {
    void request("status");
    return () => {
      disposed = true;
    };
  });
  useVisiblePoll(60000, () => void request("status"), { enabled: () => enabled() !== null });
  return (
    <Show when={enabled() !== null}>
      <div class="logs-upload-actions">
        <Show when={notice()}>
          <span role="status">{notice()}</span>
        </Show>
        <label class="logs-toolbar__follow">
          <span>{label()}</span>
          <SettingsToggle
            checked={enabled() === true}
            ariaLabel={label()}
            saving={busy()}
            onChange={(next) => {
              void request(next ? "enable" : "disable");
              return false;
            }}
          />
        </label>
        <button class="btn" disabled={busy()} onClick={() => void request("delete")}>
          {text("Delete uploaded logs", "删除已上传日志")}
        </button>
      </div>
    </Show>
  );
}
