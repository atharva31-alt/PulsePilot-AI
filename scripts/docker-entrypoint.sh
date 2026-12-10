#!/bin/sh
set -eu

umask 077
if [ "$(id -u)" -eq 0 ]; then
    data=/app/data
    if [ -L "$data" ] || [ ! -d "$data" ]; then
        echo "PulsePilot requires a real data directory at $data." >&2
        exit 1
    fi

    database=${PULSE_DB:-data/pulsepilot.sqlite}
    case "$(dirname -- "$database")" in
        /app/data|data|./data)
            database="$data/$(basename -- "$database")"
            for file in "$database" "$database-wal" "$database-shm" "$database-journal"; do
                if [ -L "$file" ] || { [ -e "$file" ] && { [ ! -f "$file" ] || [ "$(stat -c %h -- "$file")" -ne 1 ]; }; }; then
                    echo "PulsePilot requires regular, singly linked SQLite files in $data." >&2
                    exit 1
                fi
                if [ -f "$file" ]; then
                    chown -h node:node -- "$file"
                    chmod 0600 -- "$file"
                fi
            done
            ;;
    esac

    chown -h node:node -- "$data"
    chmod 0700 -- "$data"
    exec setpriv --reuid=node --regid=node --clear-groups --bounding-set=-all \
        --inh-caps=-all --ambient-caps=-all --no-new-privs -- "$@"
fi

exec "$@"
