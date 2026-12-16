# Development Mopidy server for testing mopidy-mcp. Not for production.
FROM debian:trixie-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl gnupg \
 && mkdir -p /etc/apt/keyrings \
 && curl -fsSL -o /etc/apt/keyrings/mopidy-archive-keyring.gpg https://apt.mopidy.com/mopidy-archive-keyring.gpg \
 && curl -fsSL https://apt.mopidy.com/trixie.list | sed '/^deb-src/d' > /etc/apt/sources.list.d/mopidy.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends \
      mopidy mopidy-spotify gstreamer1.0-tools python3-pip unzip \
 && rm -rf /var/lib/apt/lists/*

# Mopidy-YouTube is not packaged in apt. yt-dlp[default] pulls yt-dlp-ejs, which needs a
# JavaScript runtime (deno by default) to solve YouTube's player challenges.
RUN pip install --no-cache-dir --break-system-packages mopidy-youtube "yt-dlp[default]" \
 && case "$(dpkg --print-architecture)" in \
      arm64) DENO_ARCH=aarch64 ;; amd64) DENO_ARCH=x86_64 ;; *) echo "unsupported arch" >&2; exit 1 ;; \
    esac \
 && curl -fsSL -o /tmp/deno.zip "https://github.com/denoland/deno/releases/latest/download/deno-${DENO_ARCH}-unknown-linux-gnu.zip" \
 && unzip -q /tmp/deno.zip -d /usr/local/bin && rm /tmp/deno.zip && deno --version

# A few short sine tones so playback can be tested without any streaming account.
RUN mkdir -p /music \
 && for f in 440 523 659; do \
      gst-launch-1.0 -q audiotestsrc freq=$f num-buffers=1300 ! audioconvert ! wavenc ! filesink location=/music/tone-$f.wav; \
    done

# The mopidy package already creates the 'mopidy' system user.
RUN mkdir -p /var/lib/mopidy/.cache /var/lib/mopidy/.local/share /etc/mopidy \
 && touch /etc/mopidy/secrets.conf \
 && chown -R mopidy /var/lib/mopidy

COPY mopidy.conf /etc/mopidy/mopidy.conf

USER mopidy
EXPOSE 6680
CMD ["mopidy", "--config", "/etc/mopidy/mopidy.conf:/etc/mopidy/secrets.conf"]
