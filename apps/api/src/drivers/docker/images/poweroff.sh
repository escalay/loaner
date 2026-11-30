#!/bin/sh
# What `poweroff` (and halt, reboot) means in a machine: its first process ends, and the container with it.
kill -TERM 1
