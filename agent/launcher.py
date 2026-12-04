import sys


if __name__ == "__main__":
    if sys.argv[1:] == ["--normalize-chat-image"]:
        from agent.desktop.image_normalization import main
    else:
        from agent.server.main import main
    main()
