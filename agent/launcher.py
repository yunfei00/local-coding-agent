import sys


if __name__ == "__main__":
    if sys.argv[1:2] == ["--opencode-host"]:
        from agent.tools.opencode_host import main
        del sys.argv[1]
    elif sys.argv[1:] == ["--normalize-chat-image"]:
        from agent.desktop.image_normalization import main
    elif sys.argv[1:] == ["--computer-use-panel"]:
        from scripts.dev.computer_use import panel_main as main
    else:
        from agent.server.main import main
    main()
