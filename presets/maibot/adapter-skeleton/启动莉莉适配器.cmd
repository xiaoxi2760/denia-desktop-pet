@echo off
chcp 65001 >nul
cd /d "%~dp0"
python deskpet_adapter.py --config config.local.toml
pause
