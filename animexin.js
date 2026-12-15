async function searchResults(keyword) {
    try {
        const encoded = encodeURIComponent(keyword);
        const res = await soraFetch(`https://animexin.dev/?s=${encoded}`);
        const html = await res.text();
        const results = [];

        const articleRegex = /<article class="bs"[\s\S]*?<\/article>/g;
        const articles = html.match(articleRegex) || [];

        for (const item of articles) {
            const hrefMatch = item.match(/<a href="([^"]+)"/);
            const titleMatch = item.match(/title="([^"]+)"/) || item.match(/<div class="tt">([^<]+)/);
            const imgMatch = item.match(/<img[^>]+src="([^"]+)"/);

            if (hrefMatch && titleMatch) {
                results.push({
                    href: hrefMatch[1].trim(),
                    title: decodeHtml(titleMatch[1].trim()),
                    image: imgMatch ? imgMatch[1].trim() : ""
                });
            }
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
        const description = descMatch ? decodeHtml(descMatch[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()) : "No description available.";

        const altMatch = html.match(/<span class="alter">([^<]+)<\/span>/);
        const aliases = altMatch ? decodeHtml(altMatch[1].trim()) : "";

        const yearMatch = html.match(/Released:\s*<\/b>\s*([^<]+)/i);
        const airdate = yearMatch ? yearMatch[1].trim() : "";

        return JSON.stringify([{
            description: description,
            aliases: aliases,
            airdate: airdate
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

        const epRegex = /<li>\s*<a href="([^"]+)"[\s\S]*?<div class="epl-num">([^<]+)<\/div>/g;
        let match;

        while ((match = epRegex.exec(html)) !== null) {
            const epNum = parseFloat(match[2].trim());
            episodes.push({
                href: match[1].trim(),
                number: isNaN(epNum) ? episodes.length + 1 : epNum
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
            const serverName = decodeHtml(match[2].trim());
            if (!b64) continue;

            try {
                const decoded = base64Decode(b64);
                const srcMatch = decoded.match(/src=["']([^"']+)["']/i);
                if (!srcMatch) continue;

                let embedUrl = srcMatch[1].trim();
                if (embedUrl.startsWith("//")) embedUrl = "https:" + embedUrl;

                const embedRes = await soraFetch(embedUrl, { "Referer": "https://animexin.dev/" });
                const embedHtml = await embedRes.text();

                // 1. OK.ru (Muxed MP4 with guaranteed AAC audio)
                if (embedUrl.includes("ok.ru")) {
                    const dataMatch = embedHtml.match(/data-options="([^"]+)"/);
                    if (dataMatch) {
                        const cleanJson = dataMatch[1].replace(/&quot;/g, '"');
                        const parsed = JSON.parse(cleanJson);
                        const meta = JSON.parse(parsed.flashvars.metadata);
                        if (meta.videos) {
                            for (const v of meta.videos) {
                                streams.push({
                                    title: `${serverName} - OK.ru (${v.name})`,
                                    streamUrl: v.url,
                                    headers: { "Referer": "https://ok.ru" }
                                });
                            }
                        }
                    }
                    continue;
                }

                // 2. Dailymotion (Muxed HLS master playlist)
                if (embedUrl.includes("dailymotion.com") || embedUrl.includes("dai.ly")) {
                    const idMatch = embedUrl.match(/(?:video\/|dai\.ly\/)([a-zA-Z0-9]+)/);
                    if (idMatch) {
                        const dmRes = await soraFetch(`https://dailymotion.com{idMatch[1]}`);
                        const dmJson = await dmRes.json();
                        const autoUrl = dmJson && dmJson.qualities && dmJson.qualities.auto && dmJson.qualities.auto[0] ? dmJson.qualities.auto[0].url : null;
                        if (autoUrl) {
                            streams.push({
                                title: `${serverName} - Dailymotion`,
                                streamUrl: autoUrl,
                                headers: { "Referer": "https://dailymotion.com" }
                            });
                        }
                    }
                    continue;
                }

                // 3. Unpack obfuscated players (Vidhide / Streamwish / Filemoon)
                let targetHtml = embedHtml;
                const packedMatch = embedHtml.match(/eval\(function\(p,a,c,k,e,d\)[\s\S]*?\)\)/);
                if (packedMatch) {
                    targetHtml = unpack(packedMatch[0]);
                }

                // Extract master.m3u8 (full video+audio manifest)
                const m3u8Match = targetHtml.match(/(https?:\/\/[^\s"'`\\]+\.m3u8[^\s"'`\\]*)/);
                if (m3u8Match) {
                    const cleanM3u8 = m3u8Match[1].replace(/\\\//g, "/");
                    if (!/\/(video|audio|v|a)[-_.]?\d*\.m3u8/i.test(cleanM3u8)) {
                        streams.push({
                            title: `${serverName} - HLS`,
                            streamUrl: cleanM3u8,
                            headers: {
                                "Referer": embedUrl,
                                "Origin": getOrigin(embedUrl)
                            }
                        });
                    }
                }

                // 4. Direct MP4 fallback (excluding video-only DASH files)
                const mp4Match = targetHtml.match(/(https?:\/\/[^\s"'`\\]+\.mp4[^\s"'`\\]*)/);
                if (mp4Match) {
                    const cleanMp4 = mp4Match[1].replace(/\\\//g, "/");
                    if (!/\/(video|v)[-_.]?\d*\.mp4/i.test(cleanMp4)) {
                        streams.push({
                            title: `${serverName} - MP4`,
                            streamUrl: cleanMp4,
                            headers: {
                                "Referer": embedUrl,
                                "Origin": getOrigin(embedUrl)
                            }
                        });
                    }
                }
            } catch (err) {}
        }
    } catch (e) {}

    return JSON.stringify({ streams: streams, subtitles: [] });
}

function getOrigin(url) {
    const match = url.match(/^(https?:\/\/[^\/]+)/);
    return match ? match[1] : "https://animexin.dev";
}

function unpack(packed) {
    try {
        const fn = new Function("return " + packed.replace(/^eval/, ""));
        return fn();
    } catch (e) {
        return packed;
    }
}

function decodeHtml(str) {
    return str
        .replace(/&#8211;/g, "-")
        .replace(/&#8217;/g, "'")
        .replace(/&amp;/g, "&")
        .replace(/&quot;/g, '"')
        .replace(/&#039;/g, "'");
}

function base64Decode(input) {
    const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=";
    let str = String(input).replace(/=+$/, "");
    let output = "";
    for (let bc = 0, bs = 0, buffer, i = 0; (buffer = str.charAt(i++)); ~buffer && (bs = bc % 4 ? bs * 64 + buffer : buffer, bc++ % 4) ? (output += String.fromCharCode(255 & (bs >> ((-2 * bc) & 6)))) : 0) {
        buffer = chars.indexOf(buffer);
    }
    return output;
}

async function soraFetch(url, headers = {}) {
    const defaultHeaders = {
        "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1",
        ...headers
    };
    if (typeof fetchv2 !== "undefined") {
        return await fetchv2(url, defaultHeaders, "GET", null);
    }
    return await fetch(url, { headers: defaultHeaders });
}