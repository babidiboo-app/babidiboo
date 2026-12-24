#!/bin/sh
# Installs a downloaded babidiboo update as root, for the deb, rpm and pacman packages.
#
#   install-update.sh deb|rpm|pacman /absolute/path/to/the/package
#
# The app runs it through pkexec (src/main/services/updater/plan.ts). The polkit action
# app.babidiboo.update (app.babidiboo.update.policy, next to this file in the source) names this
# file, so the password window says "babidiboo wants to install its update" instead of showing a
# raw shell command. The packages put it at /opt/babidiboo/resources/install-update.sh, owned by root.
#
# It runs what electron-updater 6.8.9 runs for the same package (installWithCommandRunner in
# DebUpdater.js, RpmUpdater.js and PacmanUpdater.js), in the same order with the same arguments.
# Keep it in step when electron-updater is upgraded.
#
# The checks below keep the password window's promise: one package of the expected kind, given by
# absolute path, the file itself and not a link to something else. They are not a sandbox: whoever
# types the administrator password could run anything as root anyway, and polkit asks for it every
# time (auth_admin).
#
# Exit status: 0 installed; 1 the package manager failed; 2 bad arguments; 3 no package manager
# for this kind of package. Never 126 or 127: pkexec uses those for "password window closed" and
# "not allowed".
set -eu

# pkexec starts programs with a minimal environment of its own; set the search path here anyway so
# only the system's own tools run. The tests replace this one line with a folder of stand-ins.
PATH=/usr/sbin:/usr/bin:/sbin:/bin
export PATH

usage() {
  printf '%s\n' 'usage: install-update.sh deb|rpm|pacman /absolute/path/to/the/package' >&2
  exit 2
}

[ "$#" -eq 2 ] || usage
kind=$1
file=$2

# electron-updater saves the download under the name it has in the update feed: electron-builder
# names the Arch package <name>-<version>-<arch>.pacman (artifactName in electron-builder.yml).
case $kind in
  deb) extension=.deb ;;
  rpm) extension=.rpm ;;
  pacman) extension=.pacman ;;
  *) usage ;;
esac
case $file in
  /*) ;;
  *) usage ;;
esac
case $file in
  *"$extension") ;;
  *) usage ;;
esac
if [ -L "$file" ] || [ ! -f "$file" ]; then
  usage
fi

has() {
  command -v "$1" >/dev/null 2>&1
}

install_deb() {
  if has dpkg; then
    # Missing dependencies: let apt-get bring them in.
    dpkg -i "$file" || apt-get install -f -y
  elif has apt; then
    apt install -y --allow-unauthenticated --allow-downgrades --allow-change-held-packages "$file"
  else
    return 3
  fi
}

install_rpm() {
  if has zypper; then
    zypper --non-interactive --no-refresh install --allow-unsigned-rpm -f "$file"
  elif has dnf; then
    dnf install --nogpgcheck -y "$file"
  elif has yum; then
    yum install --nogpgcheck -y "$file"
  elif has rpm; then
    rpm -Uvh --replacepkgs --replacefiles --nodeps "$file"
  else
    return 3
  fi
}

install_pacman() {
  has pacman || return 3
  # A failure can come from an out-of-date package list: refresh it (no full upgrade), then retry.
  pacman -U --noconfirm "$file" || { pacman -Sy --noconfirm && pacman -U --noconfirm "$file"; }
}

status=0
"install_$kind" || status=$?
case $status in
  0 | 3) exit "$status" ;;
  *) exit 1 ;;
esac
