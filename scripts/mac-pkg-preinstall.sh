#!/bin/bash
# Recover-v3 runs outside launchd and outlives the GUI. Do not replace its
# runtime or migrate its open databases until the operator stops the terminal.
set -u
start=$SECONDS
uid="$(/usr/bin/stat -f %u /dev/console 2>/dev/null)" || exit 0
[[ "$uid" != 0 && "${3:-/}" == / ]] || exit 0

# v3 redirects stdout before Node starts, including before the port is bound.
# A retained backup, a normal LaunchAgent or a different listener is not v3.
if /usr/sbin/lsof -nP -a -u "$uid" -d 1 -Fn 2>/dev/null |
    /usr/bin/grep -Eq '^n.*/AskPepio-Safety\.[[:alnum:]]{6}/gateway\.log$'; then
  echo "[install] phase=recoveryCheck durationSec=$((SECONDS - start)) result=v3-active" >&2
  echo "请在运行 AskPepio-Recover-v3.sh 的终端按 Control+C，等待服务退出后重新安装。" >&2
  echo "Stop AskPepio-Recover-v3.sh with Control+C in its terminal before reinstalling." >&2
  exit 1
fi
echo "[install] phase=recoveryCheck durationSec=$((SECONDS - start)) result=clear"
