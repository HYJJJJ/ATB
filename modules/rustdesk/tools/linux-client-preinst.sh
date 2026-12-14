#!/bin/sh
set -e

case "$1" in
    install|upgrade)
        if [ "$(cat /proc/1/comm)" = systemd ]; then
            if systemctl is-active --quiet rustdesk.service; then
                systemctl stop rustdesk.service
            fi
            rm -f /usr/bin/libsciter-gtk.so
        fi
        ;;
esac
