# Образ "компьютера" агента. Каждый чат получает свой контейнер из этого образа,
# а папка /workspace сохраняется между перезапусками.
FROM debian:bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive \
    LANG=C.UTF-8 \
    LC_ALL=C.UTF-8 \
    PIP_BREAK_SYSTEM_PACKAGES=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PYTHONUNBUFFERED=1 \
    TERM=xterm-256color

RUN apt-get update && apt-get install -y --no-install-recommends \
      bash ca-certificates curl wget git openssh-client \
      python3 python3-pip python3-venv python3-dev \
      nodejs npm \
      build-essential pkg-config \
      jq ripgrep fd-find tree file less nano vim-tiny \
      zip unzip xz-utils bzip2 p7zip-full \
      sqlite3 procps psmisc lsof iputils-ping dnsutils netcat-openbsd \
      imagemagick ffmpeg poppler-utils pandoc \
      fonts-dejavu-core locales tzdata \
    && ln -sf /usr/bin/fdfind /usr/local/bin/fd \
    && rm -rf /var/lib/apt/lists/*

RUN pip3 install --no-cache-dir \
      requests httpx beautifulsoup4 lxml \
      numpy pandas matplotlib openpyxl xlsxwriter python-docx pypdf \
      pillow pyyaml rich tabulate python-dateutil

RUN mkdir -p /workspace && git config --system init.defaultBranch main \
    && git config --system user.name "Agent" && git config --system user.email "agent@sandbox.local" \
    && git config --system --add safe.directory '*'

WORKDIR /workspace
CMD ["sleep", "infinity"]
