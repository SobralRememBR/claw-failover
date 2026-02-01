#!/bin/bash
#
# claw-failover installer
# Installs system services for macOS (launchd) or Linux (systemd)
#

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
ASSETS_DIR="$PROJECT_DIR/assets"

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Color

log() { echo -e "${GREEN}[install]${NC} $1"; }
warn() { echo -e "${YELLOW}[install]${NC} $1"; }
error() { echo -e "${RED}[install]${NC} $1"; exit 1; }

detect_os() {
    case "$(uname -s)" in
        Darwin) echo "macos" ;;
        Linux)  echo "linux" ;;
        *)      echo "unknown" ;;
    esac
}

install_macos() {
    log "Installing for macOS (launchd)..."
    
    local LAUNCH_AGENTS="$HOME/Library/LaunchAgents"
    mkdir -p "$LAUNCH_AGENTS"
    
    # Copy plist files
    cp "$ASSETS_DIR/launchd/ai.openclaw.failover.plist" "$LAUNCH_AGENTS/"
    cp "$ASSETS_DIR/launchd/ai.openclaw.credential-sync.plist" "$LAUNCH_AGENTS/"
    
    # Update paths in plist files
    sed -i '' "s|/path/to/claw-failover|$PROJECT_DIR|g" "$LAUNCH_AGENTS/ai.openclaw.failover.plist"
    sed -i '' "s|/path/to/claw-failover|$PROJECT_DIR|g" "$LAUNCH_AGENTS/ai.openclaw.credential-sync.plist"
    
    # Load services
    launchctl load "$LAUNCH_AGENTS/ai.openclaw.failover.plist" 2>/dev/null || true
    launchctl load "$LAUNCH_AGENTS/ai.openclaw.credential-sync.plist" 2>/dev/null || true
    
    log "Services installed!"
    log "  - ai.openclaw.failover (daemon)"
    log "  - ai.openclaw.credential-sync (periodic sync)"
    
    echo ""
    log "To start now: launchctl start ai.openclaw.failover"
    log "To stop: launchctl stop ai.openclaw.failover"
    log "To uninstall: launchctl unload ~/Library/LaunchAgents/ai.openclaw.failover.plist"
}

install_linux() {
    log "Installing for Linux (systemd)..."
    
    local SYSTEMD_USER="$HOME/.config/systemd/user"
    mkdir -p "$SYSTEMD_USER"
    
    # Copy service files
    cp "$ASSETS_DIR/systemd/claw-failover.service" "$SYSTEMD_USER/"
    cp "$ASSETS_DIR/systemd/claw-credential-sync.timer" "$SYSTEMD_USER/"
    cp "$ASSETS_DIR/systemd/claw-credential-sync.service" "$SYSTEMD_USER/" 2>/dev/null || \
        echo "[Unit]
Description=OpenClaw Credential Sync
After=network.target

[Service]
Type=oneshot
ExecStart=/usr/bin/node $PROJECT_DIR/scripts/credential-sync.js push
WorkingDirectory=$PROJECT_DIR

[Install]
WantedBy=default.target" > "$SYSTEMD_USER/claw-credential-sync.service"
    
    # Update paths in service files
    sed -i "s|/path/to/claw-failover|$PROJECT_DIR|g" "$SYSTEMD_USER/claw-failover.service"
    sed -i "s|/path/to/claw-failover|$PROJECT_DIR|g" "$SYSTEMD_USER/claw-credential-sync.service"
    
    # Reload and enable
    systemctl --user daemon-reload
    systemctl --user enable claw-failover.service
    systemctl --user enable claw-credential-sync.timer
    
    log "Services installed!"
    log "  - claw-failover.service (daemon)"
    log "  - claw-credential-sync.timer (periodic sync)"
    
    echo ""
    log "To start now: systemctl --user start claw-failover"
    log "To stop: systemctl --user stop claw-failover"
    log "To view logs: journalctl --user -u claw-failover -f"
}

uninstall_macos() {
    log "Uninstalling macOS services..."
    
    launchctl unload "$HOME/Library/LaunchAgents/ai.openclaw.failover.plist" 2>/dev/null || true
    launchctl unload "$HOME/Library/LaunchAgents/ai.openclaw.credential-sync.plist" 2>/dev/null || true
    
    rm -f "$HOME/Library/LaunchAgents/ai.openclaw.failover.plist"
    rm -f "$HOME/Library/LaunchAgents/ai.openclaw.credential-sync.plist"
    
    log "Uninstalled."
}

uninstall_linux() {
    log "Uninstalling Linux services..."
    
    systemctl --user stop claw-failover.service 2>/dev/null || true
    systemctl --user stop claw-credential-sync.timer 2>/dev/null || true
    systemctl --user disable claw-failover.service 2>/dev/null || true
    systemctl --user disable claw-credential-sync.timer 2>/dev/null || true
    
    rm -f "$HOME/.config/systemd/user/claw-failover.service"
    rm -f "$HOME/.config/systemd/user/claw-credential-sync.service"
    rm -f "$HOME/.config/systemd/user/claw-credential-sync.timer"
    
    systemctl --user daemon-reload
    
    log "Uninstalled."
}

# Main
case "${1:-install}" in
    install)
        OS=$(detect_os)
        case "$OS" in
            macos) install_macos ;;
            linux) install_linux ;;
            *)     error "Unsupported OS: $OS" ;;
        esac
        ;;
    uninstall)
        OS=$(detect_os)
        case "$OS" in
            macos) uninstall_macos ;;
            linux) uninstall_linux ;;
            *)     error "Unsupported OS: $OS" ;;
        esac
        ;;
    *)
        echo "Usage: $0 [install|uninstall]"
        exit 1
        ;;
esac
