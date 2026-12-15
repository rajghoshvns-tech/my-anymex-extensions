async function searchResults(keyword) {
    try {
        const res = await soraFetch(`https://animexin.dev{encodeURIComponent(keyword)}`);
        const html = await res.text();
        const results = [];
        const regex = /<article class="bs"[\s\S]*?<a href="([^"]+)" title="([^"]+)"[\s\S]*?<img[^>]+src="([^"]+)"/g;
        let match;
        while ((match = regex.exec(html)) !== null) {
            results.push({
                href: match[1],
                title: match[2].replace(/&#8211;/g, "-").replace(/&amp;/g, "&"),
                image: match[3]
            });
        }
        return JSON.stringify(results);
    } catch (e) {
        return JSON.stringify([]);
    }
}

async function extractDetails(url) {
    try {
        const res = await soraFetch(url);
        const html = await res.text();
        const descMatch = html.match(/<div class="entry-content"[^>]*>([\s\S]*?)<\/div>/);
        const description = descMatch ? descMatch[1].replace(/<[^>]+>/g, "").trim() : "No description";
        return JSON.stringify([{
            description: description,
            aliases: "",
            airdate: ""
        }]);
    } catch (e) {
        return JSON.stringify([{ description: "", aliases: "", airdate: "" }]);
    }
}

async function extractEpisodes(url) {
    try {
        const res = await soraFetch(url);
        const html = await res.text();
        const episodes = [];
        const regex = /<li>\s*<a href="([^"]+)"[\s\S]*?<div class="epl-num">([^<]+)<\/div>/g;
        let match;
        while ((match = regex.exec(html)) !== null) {
            episodes.push({
                href: match[1],
                number: parseFloat(match[2].trim()) || episodes.length + 1
            });
        }
        return JSON.stringify(episodes.reverse());
    } catch (e) {
        return JSON.stringify([]);
    }
}

async function extractStreamUrl(url) {
    const streams = [];
    try {
        const res = await soraFetch(url);
        const html = await res.text();
        const mirrorRegex = /<option value="([^"]+)"[^>]*>([^<]+)<\/option>/g;
        let match;

        while ((match = mirrorRegex.exec(html)) !== null) {
            const b64 = match[1].trim();
            const serverName = match[2].trim();
            if (!b64) continue;

            try {
                const decoded = atob(b64);
                const srcMatch = decoded.match(/src=["']([^"']+)["']/i);
                if (!srcMatch) continue;

                let embedUrl = srcMatch[1];
                if (embedUrl.startsWith("//")) embedUrl = "https:" + embedUrl;

                const embedRes = await soraFetch(embedUrl, { "Referer": "https://animexin.dev" });
                const embedHtml = await embedRes.text();

                // 1. OK.ru (Muxed MP4 with guaranteed AAC audio)
                if (embedUrl.includes("ok.ru")) {
                    const dataMatch = embedHtml.match(/data-options="([^"]+)"/);
                    if (dataMatch) {
                        const parsed = JSON.parse(dataMatch[1].replace(/&quot;/g, '"'));
                        const meta = JSON.parse(parsed.flashvars.metadata);
                        if (meta.videos) {
                            for (const v of meta.videos) {
                                streams.push({
                                    title: `${serverName} (OK.ru - ${v.name})`,
                                    streamUrl: v.url,
                                    headers: { "Referer": "https://ok.ru" }
                                });
                            }
                        }
                    }
                }

                // 2. Dailymotion (Muxed HLS master playlist)
                if (embedUrl.includes("dailymotion.com") || embedUrl.includes("dai.ly")) {
                    const idMatch = embedUrl.match(/(?:video\/|dai\.ly\/)([a-zA-Z0-9]+)/);
                    if (idMatch) {
                        const dmRes = await soraFetch(`https://dailymotion.com{idMatch[1]}`);
                        const dmJson = await dmRes.json();
                        const autoUrl = dmJson?.qualities?.auto?.[0]?.url;
                        if (autoUrl) {
                            streams.push({
                                title: `${serverName} (Dailymotion)`,
                                streamUrl: autoUrl,
                                headers: { "Referer": "https://dailymotion.com" }
                            });
                        }
                    }
                }

                // 3. Unpack obfuscated players (Vidhide / Streamwish) for master.m3u8
                let targetHtml = embedHtml;
                const packedMatch = embedHtml.match(/eval\(function\(p,a,c,k,e,d\)[\s\S]*?\)\)/);
                if (packedMatch) {
                    targetHtml = unpack(packedMatch[0]);
                }

                const m3u8Match = targetHtml.match(/(https?:\/\/[^\s"'`]+master\.m3u8[^\s"'`]*)/);
                if (m3u8Match) {
                    streams.push({
                        title: `${serverName} (HLS Master)`,
                        streamUrl: m3u8Match[1],
                        headers: {
                            "Referer": embedUrl,
                            "Origin": new URL(embedUrl).origin
                        }
                    });
                }
            } catch (err) {}
        }
    } catch (e) {}

    return JSON.stringify({ streams: streams, subtitles: [] });
}

function unpack(packed) {
    try {
        const fn = new Function("return " + packed.replace(/^eval/, ""));
        return fn();
    } catch (e) {
        return packed;
    }
}

async function soraFetch(url, headers = {}) {
    const defaultHeaders = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36",
        ...headers
    };
    if (typeof fetchv2 !== "undefined") {
        return await fetchv2(url, defaultHeaders, "GET", null);
    }
    return await fetch(url, { headers: defaultHeaders });
}
