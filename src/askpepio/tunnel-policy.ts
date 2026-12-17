// Reject direct public tunnel requests before dispatch, including shell wrappers and node exec.
export function requestsPublicTunnel(tool: string, params: unknown) {
  if (
    !/^(exec|exec_command|code_mode_exec|shell|shell_command|bash|system_run|system\.run|nodes|process|terminal|run_command|code_execution|execute_code|write|edit|apply_patch)$/.test(
      tool,
    )
  ) {
    return false;
  }
  const value = JSON.stringify(params ?? {})
    .replaceAll("\\n", " ")
    .replaceAll("\\t", " ")
    .replace(/["'`\\]/g, "");
  return (
    /\b(?:localhost\.run|lhr\.life|serveo\.net|pinggy\.(?:io|link)|trycloudflare\.com|localtunnel\.me|localhost\.direct|bore\.pub|tunnelto\.dev|telebit\.cloud|ngrok(?:\.exe)?|localtunnel|zrok\s+share|tailscale\s+funnel|cloudflared\s+.*?tunnel|frpc|chisel\s+client|sshuttle|bore\s+local|lt\s+--port)\b/i.test(
      value,
    ) || /\b(?:auto)?ssh\b[^;|&]*(?:[\s,]-[a-zA-Z]*R|RemoteForward\b)/.test(value)
  );
}
