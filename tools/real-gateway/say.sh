#!/bin/sh
# Sends a Telegram DM from the test user (id 4242) to the bot, through the fake Bot API.
curl -s -XPOST "127.0.0.1:${TG_PORT:-8081}/inject" -H 'content-type: application/json' -d "$(jq -nc --arg t "$1" '{text:$t}')" >/dev/null
