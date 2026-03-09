import { Actor, log } from 'apify';
import * as cheerio from 'cheerio';
import type {
    ActorInput,
    SourceName,
    TranscriptResult,
    TranscriptData,
    TranscriptSections,
    TranscriptSpeakerSegment,
    QAExchange,
    Participant,
    FinancialMetric,
    ForwardLookingStatement,
    CompanySummary,
    RunSummary,
    CompanyInfo,
} from './types.js';

await Actor.init();

// ---------------------------------------------------------------------------
// Input normalisation
// ---------------------------------------------------------------------------

const rawInput = await Actor.getInput<Partial<ActorInput>>() ?? {};

const input: ActorInput = {
    tickers: rawInput.tickers ?? ['AAPL', 'MSFT'],
    companyNames: rawInput.companyNames ?? [],
    cikNumbers: rawInput.cikNumbers ?? [],
    quarters: rawInput.quarters ?? [],
    fiscalYears: rawInput.fiscalYears ?? [],
    maxTranscriptsPerCompany: Math.min(Math.max(rawInput.maxTranscriptsPerCompany ?? 4, 1), 20),
    dateFrom: rawInput.dateFrom ?? null,
    dateTo: rawInput.dateTo ?? null,
    sources: rawInput.sources ?? ['motley_fool', 'sec_edgar'],
    preferredSource: rawInput.preferredSource ?? 'motley_fool',
    extractMetrics: rawInput.extractMetrics !== false,
    extractForwardLooking: rawInput.extractForwardLooking !== false,
    includeFullText: rawInput.includeFullText !== false,
    splitBySpeaker: rawInput.splitBySpeaker !== false,
    proxyConfiguration: rawInput.proxyConfiguration ?? { useApifyProxy: false },
};

log.info('Earnings Call Scraper starting', {
    tickers: input.tickers,
    companyNames: input.companyNames,
    cikNumbers: input.cikNumbers,
    sources: input.sources,
    preferredSource: input.preferredSource,
    maxTranscriptsPerCompany: input.maxTranscriptsPerCompany,
});

// ---------------------------------------------------------------------------
// Company ticker → name lookup (lightweight in-memory map for major tickers)
// ---------------------------------------------------------------------------

const TICKER_MAP: Record<string, CompanyInfo> = {
    AAPL:  { name: 'Apple Inc.',              cik: '0000320193' },
    MSFT:  { name: 'Microsoft Corporation',   cik: '0000789019' },
    GOOGL: { name: 'Alphabet Inc.',            cik: '0001652044' },
    GOOG:  { name: 'Alphabet Inc.',            cik: '0001652044' },
    AMZN:  { name: 'Amazon.com Inc.',          cik: '0001018724' },
    META:  { name: 'Meta Platforms Inc.',      cik: '0001326801' },
    NVDA:  { name: 'NVIDIA Corporation',       cik: '0001045810' },
    TSLA:  { name: 'Tesla Inc.',               cik: '0001318605' },
    BRK:   { name: 'Berkshire Hathaway Inc.',  cik: '0001067983' },
    JPM:   { name: 'JPMorgan Chase & Co.',     cik: '0000019617' },
    JNJ:   { name: 'Johnson & Johnson',        cik: '0000200406' },
    V:     { name: 'Visa Inc.',                cik: '0001403161' },
    WMT:   { name: 'Walmart Inc.',             cik: '0000104169' },
    MA:    { name: 'Mastercard Inc.',          cik: '0001141391' },
    UNH:   { name: 'UnitedHealth Group',       cik: '0000731766' },
    HD:    { name: 'Home Depot Inc.',          cik: '0000354950' },
    PG:    { name: 'Procter & Gamble Co.',     cik: '0000080424' },
    BAC:   { name: 'Bank of America Corp.',    cik: '0000070858' },
    XOM:   { name: 'Exxon Mobil Corporation',  cik: '0000034088' },
    NFLX:  { name: 'Netflix Inc.',             cik: '0001065280' },
    CRM:   { name: 'Salesforce Inc.',          cik: '0001108524' },
    AMD:   { name: 'Advanced Micro Devices',   cik: '0000002488' },
    INTC:  { name: 'Intel Corporation',        cik: '0000050863' },
    CSCO:  { name: 'Cisco Systems Inc.',       cik: '0000858877' },
    ORCL:  { name: 'Oracle Corporation',       cik: '0001341439' },
    IBM:   { name: 'IBM Corporation',          cik: '0000051143' },
    QCOM:  { name: 'Qualcomm Inc.',            cik: '0000804328' },
    DIS:   { name: 'Walt Disney Company',      cik: '0001001039' },
    GS:    { name: 'Goldman Sachs Group',      cik: '0000886982' },
    MS:    { name: 'Morgan Stanley',           cik: '0000895421' },
    C:     { name: 'Citigroup Inc.',           cik: '0000831001' },
    WFC:   { name: 'Wells Fargo & Company',    cik: '0000072971' },
    PFE:   { name: 'Pfizer Inc.',              cik: '0000078003' },
    MRNA:  { name: 'Moderna Inc.',             cik: '0001682852' },
    ABBV:  { name: 'AbbVie Inc.',              cik: '0001551152' },
    LLY:   { name: 'Eli Lilly and Company',    cik: '0000059478' },
    T:     { name: 'AT&T Inc.',                cik: '0000732717' },
    VZ:    { name: 'Verizon Communications',   cik: '0000732712' },
    PYPL:  { name: 'PayPal Holdings Inc.',     cik: '0001633917' },
    SHOP:  { name: 'Shopify Inc.',             cik: '0001594805' },
    SQ:    { name: 'Block Inc.',               cik: '0001512673' },
    UBER:  { name: 'Uber Technologies Inc.',   cik: '0001543151' },
    LYFT:  { name: 'Lyft Inc.',               cik: '0001759509' },
    SNAP:  { name: 'Snap Inc.',               cik: '0001564408' },
    TWTR:  { name: 'Twitter Inc.',            cik: '0001418091' },
    SPOT:  { name: 'Spotify Technology SA',   cik: '0001639920' },
    ZM:    { name: 'Zoom Video Communications', cik: '0001585521' },
};

function resolveTickerToInfo(ticker: string): CompanyInfo | null {
    const upper = ticker.toUpperCase().trim();
    return TICKER_MAP[upper] ?? null;
}

// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------

const USER_AGENTS = [
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36',
    'Mozilla/5.0 (X11; Linux x86_64; rv:122.0) Gecko/20100101 Firefox/122.0',
];

function randomUA(): string {
    return USER_AGENTS[Math.floor(Math.random() * USER_AGENTS.length)];
}

async function fetchText(url: string, timeoutMs = 15000): Promise<{ text: string; status: number }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const response = await fetch(url, {
            headers: {
                'User-Agent': randomUA(),
                'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
                'Accept-Language': 'en-US,en;q=0.5',
                'Cache-Control': 'no-cache',
            },
            signal: controller.signal,
            redirect: 'follow',
        });
        const text = await response.text();
        return { text, status: response.status };
    } finally {
        clearTimeout(timer);
    }
}

async function sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
}

// ---------------------------------------------------------------------------
// Date / quarter helpers
// ---------------------------------------------------------------------------

function parseDateFilter(input: ActorInput): { from: Date | null; to: Date | null } {
    let from: Date | null = null;
    let to: Date | null = null;
    if (input.dateFrom) {
        const d = new Date(input.dateFrom);
        if (!isNaN(d.getTime())) from = d;
    }
    if (input.dateTo) {
        const d = new Date(input.dateTo);
        if (!isNaN(d.getTime())) to = d;
    }
    return { from, to };
}

function isDateInRange(dateStr: string, from: Date | null, to: Date | null): boolean {
    if (!from && !to) return true;
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return true; // can't filter unknown dates
    if (from && d < from) return false;
    if (to && d > to) return false;
    return true;
}

/** Parse quarter/year from a transcript title or date string.
 *  Returns e.g. { quarter: 'Q1 2025', fiscalYear: 2025 } or null */
function parseQuarterFromTitle(title: string): { quarter: string; fiscalYear: number } | null {
    // Patterns: "Q1 2025", "First Quarter 2024", "fiscal Q4 2024"
    const qNum = { first: 'Q1', second: 'Q2', third: 'Q3', fourth: 'Q4' };
    let match: RegExpMatchArray | null;

    // "Q1 2025" or "Q1FY2025"
    match = title.match(/\b(Q[1-4])\s*(?:FY)?\s*(\d{4})\b/i);
    if (match) {
        const fy = parseInt(match[2], 10);
        return { quarter: `${match[1].toUpperCase()} ${fy}`, fiscalYear: fy };
    }

    // "First Quarter 2025"
    const wordsMatch = title.match(/\b(first|second|third|fourth)\s+quarter[,\s]+(\d{4})\b/i);
    if (wordsMatch) {
        const q = qNum[wordsMatch[1].toLowerCase() as keyof typeof qNum];
        const fy = parseInt(wordsMatch[2], 10);
        return { quarter: `${q} ${fy}`, fiscalYear: fy };
    }

    return null;
}

function inferQuarterFromDate(dateStr: string): { quarter: string; fiscalYear: number } {
    const d = new Date(dateStr);
    const month = d.getMonth() + 1; // 1-12
    const year = d.getFullYear();
    let q: string;
    if (month <= 3) q = 'Q1';
    else if (month <= 6) q = 'Q2';
    else if (month <= 9) q = 'Q3';
    else q = 'Q4';
    return { quarter: `${q} ${year}`, fiscalYear: year };
}

function quarterMatchesFilter(quarter: string, filterQuarters: string[], filterYears: number[]): boolean {
    if (filterQuarters.length === 0 && filterYears.length === 0) return true;

    if (filterQuarters.length > 0) {
        const normalised = filterQuarters.map(q => q.toUpperCase().trim());
        if (!normalised.some(q => quarter.toUpperCase().startsWith(q) || q.startsWith(quarter.toUpperCase()))) {
            return false;
        }
    }

    if (filterYears.length > 0) {
        const yrMatch = quarter.match(/(\d{4})/);
        if (yrMatch) {
            const yr = parseInt(yrMatch[1], 10);
            if (!filterYears.includes(yr)) return false;
        }
    }

    return true;
}

// ---------------------------------------------------------------------------
// Transcript parsing helpers
// ---------------------------------------------------------------------------

function countWords(text: string): number {
    return text.trim().split(/\s+/).filter(w => w.length > 0).length;
}

/** Detect language — basic heuristic: check for non-ASCII characters */
function isLikelyEnglish(text: string): boolean {
    const sample = text.slice(0, 500);
    // High ratio of non-ASCII chars suggests non-English
    const nonAscii = (sample.match(/[^\x00-\x7F]/g) || []).length;
    return nonAscii / sample.length < 0.15;
}

/** Split transcript text into prepared remarks and Q&A sections */
function parseTranscriptSections(fullText: string, splitBySpeaker: boolean): TranscriptSections {
    const lines = fullText.split(/\n/).map(l => l.trim()).filter(l => l.length > 0);

    // Identify section markers
    const qaMarkerIdx = lines.findIndex(l =>
        /questions?\s+and\s+answers?|q\s*[&\/]\s*a\s+session|question[- ]and[- ]answer/i.test(l)
    );

    const closingMarkerIdx = lines.findIndex((l, i) =>
        i > (qaMarkerIdx > 0 ? qaMarkerIdx : 0) &&
        /thank you for (joining|participating|attending)|that concludes|end of (the )?(call|question)|this concludes/i.test(l)
    );

    const preparedLines = qaMarkerIdx > 0 ? lines.slice(0, qaMarkerIdx) : lines;
    const qaLines = qaMarkerIdx > 0
        ? lines.slice(qaMarkerIdx + 1, closingMarkerIdx > 0 ? closingMarkerIdx : undefined)
        : [];
    const closingLines = closingMarkerIdx > 0 ? lines.slice(closingMarkerIdx) : [];

    // Extract operator intro (first few lines before the first named speaker)
    let operatorIntro: string | null = null;
    const operatorLines: string[] = [];
    let firstSpeakerIdx = 0;
    for (let i = 0; i < Math.min(preparedLines.length, 10); i++) {
        const l = preparedLines[i];
        if (/^operator[:\.]|^\[operator\]/i.test(l)) {
            operatorLines.push(l);
            firstSpeakerIdx = i + 1;
        } else if (isSpeakerLine(l) && operatorLines.length > 0) {
            break;
        }
    }
    if (operatorLines.length > 0) {
        operatorIntro = operatorLines.join('\n');
    }

    const preparedRemarks: TranscriptSpeakerSegment[] = splitBySpeaker
        ? parseSpeakerSegments(preparedLines.slice(firstSpeakerIdx))
        : [];

    if (!splitBySpeaker && preparedLines.length > 0) {
        preparedRemarks.push({
            speaker: 'Multiple Speakers',
            title: 'Other',
            affiliation: '',
            text: preparedLines.join('\n'),
        });
    }

    const questionAndAnswer: QAExchange[] = splitBySpeaker
        ? parseQASegments(qaLines)
        : [];

    return {
        operatorIntro,
        preparedRemarks,
        questionAndAnswer,
        closingRemarks: closingLines.length > 0 ? closingLines.join('\n') : null,
    };
}

/** Detect if a line looks like a speaker label, e.g. "Tim Cook -- CEO" */
function isSpeakerLine(line: string): boolean {
    // Common patterns: "Name -- Title", "Name: ", "[Name]", "Name (Title)"
    return (
        /^[A-Z][a-zA-Z\s\-\.,']+\s*[-–—]+\s*[A-Za-z\s,]+$/.test(line) ||
        /^[A-Z][a-zA-Z\s\-\.,']+\s*\([A-Za-z\s,]+\)$/.test(line) ||
        /^\[.+\]$/.test(line) ||
        /^[A-Z][a-zA-Z\s\-\.']+:\s*$/.test(line)
    );
}

/** Parse a name and title from a speaker line */
function parseSpeakerLine(line: string): { name: string; title: string; affiliation: string } {
    // "Tim Cook -- Apple CEO"
    let match = line.match(/^(.+?)\s*[-–—]+\s*(.+)$/);
    if (match) {
        const name = match[1].trim();
        const titlePart = match[2].trim();
        const titleTokens = titlePart.split(',').map(t => t.trim());
        return { name, title: titleTokens[0] ?? '', affiliation: titleTokens[1] ?? '' };
    }

    // "Tim Cook (CEO)"
    match = line.match(/^(.+?)\s*\(([^)]+)\)$/);
    if (match) {
        return { name: match[1].trim(), title: match[2].trim(), affiliation: '' };
    }

    // "Tim Cook:"
    match = line.match(/^(.+?):\s*$/);
    if (match) {
        return { name: match[1].trim(), title: '', affiliation: '' };
    }

    // "[Operator]"
    match = line.match(/^\[(.+)\]$/);
    if (match) {
        return { name: match[1].trim(), title: '', affiliation: '' };
    }

    return { name: line, title: '', affiliation: '' };
}

function classifyTitle(title: string): string {
    const t = title.toUpperCase();
    if (t.includes('CEO') || t.includes('CHIEF EXECUTIVE')) return 'CEO';
    if (t.includes('CFO') || t.includes('CHIEF FINANCIAL')) return 'CFO';
    if (t.includes('COO') || t.includes('CHIEF OPERATING')) return 'COO';
    if (t.includes('CTO') || t.includes('CHIEF TECHNOLOGY')) return 'CTO';
    if (t.includes('PRESIDENT')) return 'CEO';
    if (t.includes('ANALYST')) return 'Analyst';
    if (t.includes('VP') || t.includes('VICE PRESIDENT')) return 'VP';
    return 'Other';
}

function classifyRole(title: string): 'executive' | 'analyst' | 'operator' {
    const t = title.toLowerCase();
    if (t.includes('analyst') || t.includes('research') || t.includes('securities') || t.includes('capital')) {
        return 'analyst';
    }
    if (t.includes('operator')) return 'operator';
    return 'executive';
}

function parseSpeakerSegments(lines: string[]): TranscriptSpeakerSegment[] {
    const segments: TranscriptSpeakerSegment[] = [];
    let currentSpeaker: { name: string; title: string; affiliation: string } | null = null;
    let currentText: string[] = [];

    for (const line of lines) {
        if (isSpeakerLine(line)) {
            if (currentSpeaker && currentText.length > 0) {
                segments.push({
                    speaker: currentSpeaker.name,
                    title: classifyTitle(currentSpeaker.title),
                    affiliation: currentSpeaker.affiliation,
                    text: currentText.join(' '),
                });
            }
            currentSpeaker = parseSpeakerLine(line);
            currentText = [];
        } else if (currentSpeaker) {
            currentText.push(line);
        } else {
            // Text before first speaker — create an anonymous segment
            currentSpeaker = { name: 'Unidentified', title: '', affiliation: '' };
            currentText = [line];
        }
    }

    if (currentSpeaker && currentText.length > 0) {
        segments.push({
            speaker: currentSpeaker.name,
            title: classifyTitle(currentSpeaker.title),
            affiliation: currentSpeaker.affiliation,
            text: currentText.join(' '),
        });
    }

    return segments;
}

function parseQASegments(lines: string[]): QAExchange[] {
    const exchanges: QAExchange[] = [];
    const segments = parseSpeakerSegments(lines);

    // Pair question (analyst) with answer (executive)
    let i = 0;
    while (i < segments.length) {
        const seg = segments[i];
        const role = classifyRole(seg.title + ' ' + seg.affiliation);

        if (role === 'analyst' || seg.title === 'Analyst') {
            // Question
            const answer = segments[i + 1];
            if (answer) {
                exchanges.push({
                    questionSpeaker: seg.speaker,
                    questionAffiliation: seg.affiliation || 'Unknown',
                    questionText: seg.text,
                    answerSpeaker: answer.speaker,
                    answerTitle: answer.title,
                    answerText: answer.text,
                });
                i += 2;
            } else {
                i++;
            }
        } else {
            i++;
        }
    }

    return exchanges;
}

/** Collect unique participants from sections */
function extractParticipants(sections: TranscriptSections): Participant[] {
    const seen = new Map<string, Participant>();

    function addParticipant(name: string, title: string, affiliation: string) {
        if (!seen.has(name)) {
            seen.set(name, {
                name,
                title: title || null,
                affiliation: affiliation || 'Unknown',
                role: classifyRole(title + ' ' + affiliation),
            });
        }
    }

    if (sections.operatorIntro) {
        addParticipant('Operator', 'Operator', 'Conference Call Operator');
    }
    for (const seg of sections.preparedRemarks) {
        addParticipant(seg.speaker, seg.title, seg.affiliation);
    }
    for (const qa of sections.questionAndAnswer) {
        addParticipant(qa.questionSpeaker, 'Analyst', qa.questionAffiliation);
        addParticipant(qa.answerSpeaker, qa.answerTitle, '');
    }

    return Array.from(seen.values());
}

// ---------------------------------------------------------------------------
// Financial metric extraction
// ---------------------------------------------------------------------------

const METRIC_PATTERNS: Array<{
    name: FinancialMetric['name'];
    pattern: RegExp;
}> = [
    { name: 'revenue', pattern: /revenue[s]?\s+(?:of|was|were|totaled?|reached?|grew to)?\s*\$?[\d.,]+\s*(?:billion|million|B|M)?/gi },
    { name: 'eps', pattern: /(?:earnings|EPS|diluted EPS|adjusted EPS)\s+(?:of|was|were)?\s*\$?[\d.,]+(?:\s+per share)?/gi },
    { name: 'gross_margin', pattern: /gross\s+margin[s]?\s+(?:of|was|were)?\s*[\d.,]+\s*%/gi },
    { name: 'operating_income', pattern: /operating\s+(?:income|profit|earnings)\s+(?:of|was|were)?\s*\$?[\d.,]+\s*(?:billion|million|B|M)?/gi },
    { name: 'net_income', pattern: /net\s+(?:income|earnings|profit)\s+(?:of|was|were)?\s*\$?[\d.,]+\s*(?:billion|million|B|M)?/gi },
    { name: 'guidance', pattern: /(?:guidance|outlook|forecast)\s+(?:of|is|for)?\s*\$?[\d.,]+/gi },
];

function extractFinancialMetrics(text: string): FinancialMetric[] {
    const metrics: FinancialMetric[] = [];

    for (const { name, pattern } of METRIC_PATTERNS) {
        let match: RegExpExecArray | null;
        pattern.lastIndex = 0;
        while ((match = pattern.exec(text)) !== null) {
            const value = match[0].trim();
            // Extract surrounding context (100 chars before and after)
            const start = Math.max(0, match.index - 80);
            const end = Math.min(text.length, match.index + match[0].length + 80);
            const context = text.slice(start, end).replace(/\s+/g, ' ').trim();

            // Try to detect period context nearby
            const periodMatch = context.match(/\b(Q[1-4]\s+\d{4}|\d{4}|fiscal\s+\d{4}|full year|annual)\b/i);

            metrics.push({
                name,
                value,
                period: periodMatch ? periodMatch[0] : null,
                context,
            });
        }
    }

    return metrics.slice(0, 50); // Cap at 50 metrics per transcript
}

// ---------------------------------------------------------------------------
// Forward-looking statement extraction
// ---------------------------------------------------------------------------

const FORWARD_LOOKING_PATTERNS: Array<{ category: ForwardLookingStatement['category']; pattern: RegExp }> = [
    { category: 'guidance', pattern: /(?:we\s+(?:expect|anticipate|project|guide|forecast)|our\s+guidance)[^.!?]+[.!?]/gi },
    { category: 'outlook', pattern: /(?:looking\s+(?:ahead|forward)|for\s+(?:the\s+)?(?:next|coming|full)\s+(?:quarter|year|fiscal))[^.!?]+[.!?]/gi },
    { category: 'expectation', pattern: /(?:we\s+(?:believe|think|feel confident|remain confident)|management\s+expects)[^.!?]+[.!?]/gi },
    { category: 'target', pattern: /(?:our\s+(?:target|goal|aim|objective)|we\s+(?:plan|intend|aim|target))[^.!?]+[.!?]/gi },
];

function extractForwardLookingStatements(
    text: string,
    sections: TranscriptSections,
): ForwardLookingStatement[] {
    const statements: ForwardLookingStatement[] = [];

    for (const { category, pattern } of FORWARD_LOOKING_PATTERNS) {
        let match: RegExpExecArray | null;
        pattern.lastIndex = 0;
        while ((match = pattern.exec(text)) !== null) {
            const statement = match[0].trim();
            if (statement.length < 20) continue;

            // Try to find who said it by checking nearby speaker segments
            let speaker = 'Unknown';
            const matchPos = match.index;

            // Check prepared remarks
            let charPos = 0;
            for (const seg of sections.preparedRemarks) {
                const segLen = seg.text.length;
                if (charPos <= matchPos && matchPos <= charPos + segLen) {
                    speaker = seg.speaker;
                    break;
                }
                charPos += segLen + 1;
            }

            statements.push({ statement, speaker, category });
        }
    }

    return statements.slice(0, 30); // Cap at 30 statements
}

// ---------------------------------------------------------------------------
// Motley Fool scraper
// ---------------------------------------------------------------------------

async function scrapeMotleyFool(
    ticker: string,
    companyName: string,
): Promise<Array<{ url: string; title: string; date: string }>> {
    const links: Array<{ url: string; title: string; date: string }> = [];

    try {
        // Motley Fool earnings transcript search
        const searchUrl = `https://www.fool.com/earnings-call-transcripts/?ticker=${encodeURIComponent(ticker)}`;
        log.debug(`Motley Fool search: ${searchUrl}`);
        await sleep(500);

        const { text, status } = await fetchText(searchUrl);
        if (status === 403 || status === 429) {
            log.warning(`Motley Fool blocked (${status}) for ${ticker}`);
            return links;
        }

        const $ = cheerio.load(text);

        // Collect article links from search results
        $('a[href]').each((_i, el) => {
            const href = $(el).attr('href') ?? '';
            const linkText = $(el).text().trim();

            // Motley Fool transcript URLs contain "earnings-call-transcript"
            if (
                href.includes('earnings-call-transcript') &&
                (linkText.toLowerCase().includes(ticker.toLowerCase()) ||
                    linkText.toLowerCase().includes(companyName.toLowerCase().split(' ')[0]))
            ) {
                const fullUrl = href.startsWith('http') ? href : `https://www.fool.com${href}`;
                // Extract date from URL if possible (format: /2024/01/15/)
                const dateMatch = fullUrl.match(/\/(\d{4})\/(\d{2})\/(\d{2})\//);
                const date = dateMatch
                    ? `${dateMatch[1]}-${dateMatch[2]}-${dateMatch[3]}`
                    : new Date().toISOString().slice(0, 10);

                if (!links.some(l => l.url === fullUrl)) {
                    links.push({ url: fullUrl, title: linkText, date });
                }
            }
        });

        // Also try direct URL pattern for recent transcripts
        if (links.length === 0) {
            const altUrl = `https://www.fool.com/search/solr.aspx?q=${encodeURIComponent(ticker + ' earnings call transcript')}&source=&resultsperpage=10`;
            await sleep(300);
            const { text: altText, status: altStatus } = await fetchText(altUrl);

            if (altStatus === 200) {
                const $alt = cheerio.load(altText);
                $alt('a[href*="earnings-call-transcript"]').each((_i, el) => {
                    const href = $alt(el).attr('href') ?? '';
                    const linkText = $alt(el).text().trim();
                    const fullUrl = href.startsWith('http') ? href : `https://www.fool.com${href}`;
                    const dateMatch = fullUrl.match(/\/(\d{4})\/(\d{2})\/(\d{2})\//);
                    const date = dateMatch
                        ? `${dateMatch[1]}-${dateMatch[2]}-${dateMatch[3]}`
                        : new Date().toISOString().slice(0, 10);

                    if (!links.some(l => l.url === fullUrl)) {
                        links.push({ url: fullUrl, title: linkText, date });
                    }
                });
            }
        }
    } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        log.warning(`Motley Fool search failed for ${ticker}: ${msg}`);
    }

    return links;
}

async function fetchMotleyFoolTranscript(
    url: string,
    ticker: string,
    companyName: string,
    cik: string | null,
    includeFullText: boolean,
    splitBySpeaker: boolean,
    extractMetrics: boolean,
    extractFLS: boolean,
): Promise<TranscriptResult | null> {
    await sleep(800);

    const errors: string[] = [];

    try {
        const { text, status } = await fetchText(url);

        if (status === 403 || status === 429) {
            errors.push('SOURCE_BLOCKED');
            return null;
        }
        if (status !== 200) {
            errors.push(`PARSE_ERROR: HTTP ${status}`);
            return null;
        }

        const $ = cheerio.load(text);

        // Extract title and date
        const title = $('h1').first().text().trim() ||
            $('title').text().trim() ||
            `${companyName} Earnings Call`;

        // Motley Fool dates are usually in an article header
        let callDate = new Date().toISOString().slice(0, 10);
        const dateEl = $('time[datetime]').first();
        if (dateEl.length > 0) {
            const dt = dateEl.attr('datetime') ?? '';
            if (dt) callDate = dt.slice(0, 10);
        } else {
            // Try meta tags
            const metaDate = $('meta[property="article:published_time"]').attr('content') ?? '';
            if (metaDate) callDate = metaDate.slice(0, 10);
        }

        // Extract the main article body
        let articleText = '';
        const bodySelectors = [
            'article',
            '[class*="article-body"]',
            '[class*="body"]',
            '.content',
            'main',
        ];
        for (const sel of bodySelectors) {
            const el = $(sel).first();
            if (el.length > 0) {
                // Remove nav, ads, related articles
                el.find('nav, aside, .advertisement, .related, script, style').remove();
                articleText = el.text().replace(/\s+/g, ' ').trim();
                if (articleText.length > 500) break;
            }
        }

        if (articleText.length < 100) {
            errors.push('PARSE_ERROR: Insufficient article text extracted');
            return null;
        }

        // Check if truncated (paywall indicator)
        const isPartial = /subscribe|sign\s+in|premium\s+content|unlock/i.test(articleText.slice(-500));
        if (isPartial) {
            errors.push('PARTIAL_TRANSCRIPT');
        }

        // Detect language
        if (!isLikelyEnglish(articleText)) {
            errors.push('NON_ENGLISH_TRANSCRIPT');
        }

        // Parse quarter/year from title
        const quarterInfo = parseQuarterFromTitle(title) ?? inferQuarterFromDate(callDate);

        // Parse sections
        const sections = parseTranscriptSections(articleText, splitBySpeaker);

        // If no structured sections found, treat as single block
        if (sections.preparedRemarks.length === 0 && splitBySpeaker) {
            errors.push('SPEAKER_IDENTIFICATION_FAILED');
            sections.preparedRemarks.push({
                speaker: 'Unknown',
                title: 'Other',
                affiliation: '',
                text: articleText,
            });
        }

        const transcriptData: TranscriptData = {
            fullText: includeFullText ? articleText : null,
            wordCount: countWords(articleText),
            sections,
        };

        const participants = extractParticipants(sections);
        const metrics = extractMetrics ? extractFinancialMetrics(articleText) : [];
        const fls = extractFLS ? extractForwardLookingStatements(articleText, sections) : [];

        return {
            ticker,
            companyName,
            cik,
            quarter: quarterInfo.quarter,
            fiscalYear: quarterInfo.fiscalYear,
            callDate,
            callType: 'earnings',
            source: 'motley_fool',
            sourceUrl: url,
            transcript: transcriptData,
            participants,
            metrics,
            forwardLookingStatements: fls,
            scrapedAt: new Date().toISOString(),
            errors,
        };
    } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        log.warning(`Failed to fetch Motley Fool transcript at ${url}: ${msg}`);
        return null;
    }
}

// ---------------------------------------------------------------------------
// SEC EDGAR scraper
// ---------------------------------------------------------------------------

const EDGAR_BASE = 'https://www.sec.gov';
const EDGAR_SEARCH = 'https://efts.sec.gov/LATEST/search-index?q=%22earnings+call%22&dateRange=custom&startdt=2020-01-01&enddt=2026-12-31&forms=8-K';

async function searchEdgarByCik(
    cik: string,
    ticker: string,
    maxResults: number,
): Promise<Array<{ url: string; title: string; date: string }>> {
    const links: Array<{ url: string; title: string; date: string }> = [];

    try {
        // Normalise CIK to 10 digits
        const paddedCik = cik.replace(/^0+/, '').padStart(10, '0');

        // SEC EDGAR submissions API
        const submissionsUrl = `${EDGAR_BASE}/cgi-bin/browse-edgar?action=getcompany&CIK=${paddedCik}&type=8-K&dateb=&owner=include&count=${maxResults * 3}&search_text=`;
        await sleep(200);
        const { text, status } = await fetchText(submissionsUrl);
        if (status !== 200) {
            log.warning(`EDGAR submissions API returned ${status} for CIK ${cik}`);
            return links;
        }

        const $ = cheerio.load(text);

        $('table.tableFile2 tr').each((_i, el) => {
            const cells = $(el).find('td');
            if (cells.length < 4) return;
            const formType = $(cells[0]).text().trim();
            const date = $(cells[3]).text().trim();

            if (formType === '8-K' && date) {
                const linkEl = $(cells[1]).find('a').first();
                const href = linkEl.attr('href') ?? '';
                if (href) {
                    const fullUrl = href.startsWith('http') ? href : `${EDGAR_BASE}${href}`;
                    links.push({
                        url: fullUrl,
                        title: `${ticker} 8-K filing ${date}`,
                        date,
                    });
                }
            }
        });
    } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        log.warning(`EDGAR search failed for CIK ${cik}: ${msg}`);
    }

    return links.slice(0, maxResults * 2);
}

async function searchEdgarByTicker(
    ticker: string,
    maxResults: number,
): Promise<Array<{ url: string; title: string; date: string }>> {
    try {
        // Use EDGAR full-text search for 8-K filings
        const searchUrl = `https://efts.sec.gov/LATEST/search-index?q=%22${encodeURIComponent(ticker)}%22+%22earnings+call%22&forms=8-K&dateRange=custom&startdt=2020-01-01&enddt=2026-12-31`;
        await sleep(300);
        const { text, status } = await fetchText(searchUrl);

        if (status !== 200) return [];

        const data = JSON.parse(text);
        const hits = (data?.hits?.hits ?? []) as Array<{ _source?: { period_of_report?: string; file_date?: string; entity_name?: string }; _id?: string }>;

        return hits.slice(0, maxResults).map((hit) => {
            const src = hit._source ?? {};
            return {
                url: `${EDGAR_BASE}/Archives/edgar/data/${hit._id ?? ''}`,
                title: `${src.entity_name ?? ticker} 8-K ${src.period_of_report ?? ''}`,
                date: src.file_date ?? new Date().toISOString().slice(0, 10),
            };
        });
    } catch {
        return [];
    }
}

async function fetchEdgarFilingTranscript(
    filingUrl: string,
    ticker: string,
    companyName: string,
    cik: string | null,
    includeFullText: boolean,
    splitBySpeaker: boolean,
    extractMetricsFlag: boolean,
    extractFLSFlag: boolean,
): Promise<TranscriptResult | null> {
    await sleep(400);
    const errors: string[] = [];

    try {
        const { text: indexText, status } = await fetchText(filingUrl);
        if (status !== 200) return null;

        const $ = cheerio.load(indexText);

        // Find the actual document link (exhibit 99.1 often contains the earnings call transcript)
        let transcriptUrl: string | null = null;
        $('a[href]').each((_i, el) => {
            const href = $(el).attr('href') ?? '';
            const linkText = $(el).text().toLowerCase();
            if (
                !transcriptUrl &&
                (linkText.includes('transcript') || linkText.includes('ex-99') || linkText.includes('ex99') || href.includes('ex99'))
            ) {
                transcriptUrl = href.startsWith('http') ? href : `${EDGAR_BASE}${href}`;
            }
        });

        // Fallback: look for .htm or .txt links
        if (!transcriptUrl) {
            $('a[href$=".htm"], a[href$=".html"], a[href$=".txt"]').each((_i, el) => {
                if (!transcriptUrl) {
                    const href = $(el).attr('href') ?? '';
                    transcriptUrl = href.startsWith('http') ? href : `${EDGAR_BASE}${href}`;
                }
            });
        }

        if (!transcriptUrl) {
            errors.push('SEC_FILING_FORMAT_UNKNOWN');
            return null;
        }

        await sleep(300);
        const { text: transcriptText, status: tStatus } = await fetchText(transcriptUrl);
        if (tStatus !== 200 || transcriptText.length < 200) {
            errors.push('PARSE_ERROR: Transcript document too short');
            return null;
        }

        const $t = cheerio.load(transcriptText);
        // Remove script/style
        $t('script, style').remove();
        const rawText = $t('body').text().replace(/\s+/g, ' ').trim();

        if (rawText.length < 200) {
            errors.push('PARSE_ERROR: Insufficient text in EDGAR filing');
            return null;
        }

        // Check if this looks like an earnings call transcript
        const isTranscript = /(?:earnings\s+call|conference\s+call|financial\s+results|quarterly\s+(?:results|earnings))/i.test(rawText.slice(0, 2000));
        if (!isTranscript) {
            // Not a transcript — skip
            return null;
        }

        if (!isLikelyEnglish(rawText)) {
            errors.push('NON_ENGLISH_TRANSCRIPT');
        }

        // Try to find the date from the document
        let callDate = new Date().toISOString().slice(0, 10);
        const dateMatch = rawText.match(/(?:(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2},?\s+\d{4}|\d{4}-\d{2}-\d{2})/);
        if (dateMatch) {
            const d = new Date(dateMatch[0]);
            if (!isNaN(d.getTime())) callDate = d.toISOString().slice(0, 10);
        }

        const quarterInfo = inferQuarterFromDate(callDate);
        const sections = parseTranscriptSections(rawText, splitBySpeaker);

        if (sections.preparedRemarks.length === 0 && splitBySpeaker) {
            errors.push('SPEAKER_IDENTIFICATION_FAILED');
            sections.preparedRemarks.push({
                speaker: 'Unknown',
                title: 'Other',
                affiliation: '',
                text: rawText,
            });
        }

        const transcriptData: TranscriptData = {
            fullText: includeFullText ? rawText : null,
            wordCount: countWords(rawText),
            sections,
        };

        const participants = extractParticipants(sections);
        const metrics = extractMetricsFlag ? extractFinancialMetrics(rawText) : [];
        const fls = extractFLSFlag ? extractForwardLookingStatements(rawText, sections) : [];

        return {
            ticker,
            companyName,
            cik,
            quarter: quarterInfo.quarter,
            fiscalYear: quarterInfo.fiscalYear,
            callDate,
            callType: 'earnings',
            source: 'sec_edgar',
            sourceUrl: transcriptUrl,
            transcript: transcriptData,
            participants,
            metrics,
            forwardLookingStatements: fls,
            scrapedAt: new Date().toISOString(),
            errors,
        };
    } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        log.warning(`Failed to fetch EDGAR filing at ${filingUrl}: ${msg}`);
        return null;
    }
}

// ---------------------------------------------------------------------------
// Seeking Alpha scraper (best-effort, may be partially blocked)
// ---------------------------------------------------------------------------

async function scrapeSeekingAlpha(
    ticker: string,
    companyName: string,
): Promise<Array<{ url: string; title: string; date: string }>> {
    const links: Array<{ url: string; title: string; date: string }> = [];

    try {
        const searchUrl = `https://seekingalpha.com/symbol/${encodeURIComponent(ticker)}/earnings/transcripts`;
        await sleep(1000);
        const { text, status } = await fetchText(searchUrl);

        if (status === 403 || status === 429 || status === 401) {
            log.warning(`Seeking Alpha blocked (${status}) for ${ticker} — SOURCE_BLOCKED`);
            return links;
        }

        const $ = cheerio.load(text);
        $('a[href*="/article/"]').each((_i, el) => {
            const href = $(el).attr('href') ?? '';
            const linkText = $(el).text().trim();
            if (
                href.includes('earnings-call-transcript') ||
                linkText.toLowerCase().includes('earnings call transcript')
            ) {
                const fullUrl = href.startsWith('http') ? href : `https://seekingalpha.com${href}`;
                const dateMatch = fullUrl.match(/\/(\d{4}-\d{2}-\d{2})|\/(\d{4})\/(\d{2})\/(\d{2})/);
                const date = dateMatch
                    ? (dateMatch[1] ?? `${dateMatch[2]}-${dateMatch[3]}-${dateMatch[4]}`)
                    : new Date().toISOString().slice(0, 10);

                if (!links.some(l => l.url === fullUrl)) {
                    links.push({ url: fullUrl, title: linkText, date });
                }
            }
        });
    } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        log.warning(`Seeking Alpha scrape failed for ${ticker}: ${msg}`);
    }

    return links;
}

async function fetchSeekingAlphaTranscript(
    url: string,
    ticker: string,
    companyName: string,
    cik: string | null,
    includeFullText: boolean,
    splitBySpeaker: boolean,
    extractMetricsFlag: boolean,
    extractFLSFlag: boolean,
): Promise<TranscriptResult | null> {
    await sleep(1200);
    const errors: string[] = [];

    try {
        const { text, status } = await fetchText(url);

        if (status === 403 || status === 429 || status === 401) {
            errors.push('SOURCE_BLOCKED');
            return null;
        }

        const $ = cheerio.load(text);
        const title = $('h1').first().text().trim();

        let callDate = new Date().toISOString().slice(0, 10);
        const dateEl = $('time[datetime], [datetime]').first();
        if (dateEl.length > 0) {
            const dt = dateEl.attr('datetime') ?? '';
            if (dt) callDate = dt.slice(0, 10);
        }

        $('nav, header, footer, aside, .advertisement, script, style').remove();

        const articleEl = $('article, [data-test-id="article-body"], .paywall-full-content, .sa-art').first();
        let articleText = articleEl.length > 0
            ? articleEl.text().replace(/\s+/g, ' ').trim()
            : $('body').text().replace(/\s+/g, ' ').trim();

        const isPartial = /subscribe|sign\s+in|premium|paywall|unlock\s+this/i.test(articleText.slice(-500));
        if (isPartial) {
            errors.push('PARTIAL_TRANSCRIPT');
        }

        if (articleText.length < 200) {
            errors.push('PARSE_ERROR: Insufficient content from Seeking Alpha');
            return null;
        }

        if (!isLikelyEnglish(articleText)) {
            errors.push('NON_ENGLISH_TRANSCRIPT');
        }

        const quarterInfo = parseQuarterFromTitle(title) ?? inferQuarterFromDate(callDate);
        const sections = parseTranscriptSections(articleText, splitBySpeaker);

        if (sections.preparedRemarks.length === 0 && splitBySpeaker) {
            errors.push('SPEAKER_IDENTIFICATION_FAILED');
            sections.preparedRemarks.push({
                speaker: 'Unknown',
                title: 'Other',
                affiliation: '',
                text: articleText,
            });
        }

        const transcriptData: TranscriptData = {
            fullText: includeFullText ? articleText : null,
            wordCount: countWords(articleText),
            sections,
        };

        const participants = extractParticipants(sections);
        const metrics = extractMetricsFlag ? extractFinancialMetrics(articleText) : [];
        const fls = extractFLSFlag ? extractForwardLookingStatements(articleText, sections) : [];

        return {
            ticker,
            companyName,
            cik,
            quarter: quarterInfo.quarter,
            fiscalYear: quarterInfo.fiscalYear,
            callDate,
            callType: 'earnings',
            source: 'seeking_alpha',
            sourceUrl: url,
            transcript: transcriptData,
            participants,
            metrics,
            forwardLookingStatements: fls,
            scrapedAt: new Date().toISOString(),
            errors,
        };
    } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        log.warning(`Failed to fetch Seeking Alpha transcript at ${url}: ${msg}`);
        return null;
    }
}

// ---------------------------------------------------------------------------
// Per-company orchestration
// ---------------------------------------------------------------------------

async function processCompany(
    ticker: string,
    companyName: string,
    cik: string | null,
    dateFilter: { from: Date | null; to: Date | null },
): Promise<{ results: TranscriptResult[]; errors: string[] }> {
    const results: TranscriptResult[] = [];
    const errors: string[] = [];
    const usedUrls = new Set<string>();

    // Order sources by preference
    const orderedSources: SourceName[] = [
        input.preferredSource,
        ...input.sources.filter(s => s !== input.preferredSource),
    ].filter(s => input.sources.includes(s));

    for (const source of orderedSources) {
        if (results.length >= input.maxTranscriptsPerCompany) break;

        log.info(`Trying source "${source}" for ${ticker}`);

        if (source === 'motley_fool') {
            const links = await scrapeMotleyFool(ticker, companyName);

            if (links.length === 0) {
                log.info(`No Motley Fool links found for ${ticker}`);
            }

            for (const link of links) {
                if (results.length >= input.maxTranscriptsPerCompany) break;
                if (usedUrls.has(link.url)) continue;
                usedUrls.add(link.url);

                // Quarter filter
                const qInfo = parseQuarterFromTitle(link.title) ?? inferQuarterFromDate(link.date);
                if (!quarterMatchesFilter(qInfo.quarter, input.quarters, input.fiscalYears)) continue;
                if (!isDateInRange(link.date, dateFilter.from, dateFilter.to)) continue;

                const result = await fetchMotleyFoolTranscript(
                    link.url, ticker, companyName, cik,
                    input.includeFullText, input.splitBySpeaker,
                    input.extractMetrics, input.extractForwardLooking,
                );

                if (result) {
                    results.push(result);
                } else {
                    errors.push(`motley_fool: failed to fetch ${link.url}`);
                }
            }
        }

        if (source === 'sec_edgar' && results.length < input.maxTranscriptsPerCompany) {
            const edgarLinks = cik
                ? await searchEdgarByCik(cik, ticker, input.maxTranscriptsPerCompany * 3)
                : await searchEdgarByTicker(ticker, input.maxTranscriptsPerCompany * 3);

            if (edgarLinks.length === 0) {
                log.info(`No EDGAR filings found for ${ticker}`);
            }

            for (const link of edgarLinks) {
                if (results.length >= input.maxTranscriptsPerCompany) break;
                if (usedUrls.has(link.url)) continue;
                usedUrls.add(link.url);

                const qInfo = parseQuarterFromTitle(link.title) ?? inferQuarterFromDate(link.date);
                if (!quarterMatchesFilter(qInfo.quarter, input.quarters, input.fiscalYears)) continue;
                if (!isDateInRange(link.date, dateFilter.from, dateFilter.to)) continue;

                const result = await fetchEdgarFilingTranscript(
                    link.url, ticker, companyName, cik,
                    input.includeFullText, input.splitBySpeaker,
                    input.extractMetrics, input.extractForwardLooking,
                );

                if (result) {
                    results.push(result);
                } else {
                    errors.push(`sec_edgar: no transcript in ${link.url}`);
                }
            }
        }

        if (source === 'seeking_alpha' && results.length < input.maxTranscriptsPerCompany) {
            const saLinks = await scrapeSeekingAlpha(ticker, companyName);

            for (const link of saLinks) {
                if (results.length >= input.maxTranscriptsPerCompany) break;
                if (usedUrls.has(link.url)) continue;
                usedUrls.add(link.url);

                const qInfo = parseQuarterFromTitle(link.title) ?? inferQuarterFromDate(link.date);
                if (!quarterMatchesFilter(qInfo.quarter, input.quarters, input.fiscalYears)) continue;
                if (!isDateInRange(link.date, dateFilter.from, dateFilter.to)) continue;

                const result = await fetchSeekingAlphaTranscript(
                    link.url, ticker, companyName, cik,
                    input.includeFullText, input.splitBySpeaker,
                    input.extractMetrics, input.extractForwardLooking,
                );

                if (result) {
                    results.push(result);
                } else {
                    errors.push(`seeking_alpha: failed to fetch ${link.url}`);
                }
            }
        }
    }

    return { results, errors };
}

// ---------------------------------------------------------------------------
// Main execution
// ---------------------------------------------------------------------------

const startTime = Date.now();
const dateFilter = parseDateFilter(input);

// Resolve all company targets
interface CompanyTarget {
    ticker: string;
    companyName: string;
    cik: string | null;
}

const targets: CompanyTarget[] = [];

for (const ticker of input.tickers) {
    const info = resolveTickerToInfo(ticker);
    if (info) {
        targets.push({ ticker: ticker.toUpperCase(), companyName: info.name, cik: info.cik ?? null });
    } else {
        // Unknown ticker — use ticker as company name, try anyway
        log.warning(`Ticker "${ticker}" not in local map — attempting scrape with ticker as company name`);
        targets.push({ ticker: ticker.toUpperCase(), companyName: ticker.toUpperCase(), cik: null });
    }
}

// Company names provided directly
for (const name of input.companyNames) {
    // Avoid duplicates
    if (!targets.some(t => t.companyName.toLowerCase() === name.toLowerCase())) {
        targets.push({ ticker: name.toUpperCase().slice(0, 5), companyName: name, cik: null });
    }
}

// CIK numbers provided directly
for (const cik of input.cikNumbers) {
    if (!targets.some(t => t.cik === cik)) {
        // Try to find name from local map
        const entry = Object.entries(TICKER_MAP).find(([, v]) => v.cik === cik);
        if (entry) {
            const [tkr, info] = entry;
            targets.push({ ticker: tkr, companyName: info.name, cik });
        } else {
            targets.push({ ticker: `CIK${cik}`, companyName: `Company CIK ${cik}`, cik });
        }
    }
}

if (targets.length === 0) {
    log.error('No valid companies to process. Provide tickers, companyNames, or cikNumbers.');
    const summary: RunSummary = {
        totalTranscriptsScraped: 0,
        totalCompaniesSearched: 0,
        totalErrors: 1,
        companySummary: [],
        sourceBreakdown: { motley_fool: 0, seeking_alpha: 0, sec_edgar: 0 },
        durationMs: Date.now() - startTime,
    };
    await Actor.setValue('OUTPUT', JSON.stringify(summary), { contentType: 'application/json' });
    await Actor.exit();
}

log.info(`Processing ${targets.length} company target(s)...`);

let totalTranscripts = 0;
let totalErrors = 0;
const companySummaries: CompanySummary[] = [];
const sourceBreakdown: Record<SourceName, number> = { motley_fool: 0, seeking_alpha: 0, sec_edgar: 0 };

for (const target of targets) {
    log.info(`Processing company: ${target.ticker} (${target.companyName})`);

    const { results, errors: companyErrors } = await processCompany(
        target.ticker,
        target.companyName,
        target.cik,
        dateFilter,
    );

    if (results.length === 0) {
        log.warning(`No transcripts found for ${target.ticker} — NO_TRANSCRIPTS_AVAILABLE`);
        totalErrors++;
    }

    for (const result of results) {
        await Actor.pushData(result);
        totalTranscripts++;
        sourceBreakdown[result.source]++;

        try {
            await Actor.charge({ eventName: 'transcript-scraped', count: 1 });
        } catch (chargeErr) {
            const msg = chargeErr instanceof Error ? chargeErr.message : String(chargeErr);
            log.debug(`PPE charge skipped (not configured or free tier): ${msg}`);
        }
    }

    totalErrors += companyErrors.length;

    companySummaries.push({
        ticker: target.ticker,
        companyName: target.companyName,
        transcriptsFound: results.length,
        quartersAvailable: results.map(r => r.quarter),
    });

    log.info(`${target.ticker}: ${results.length} transcript(s) saved`);
}

// Write run summary to KV store
const summary: RunSummary = {
    totalTranscriptsScraped: totalTranscripts,
    totalCompaniesSearched: targets.length,
    totalErrors,
    companySummary: companySummaries,
    sourceBreakdown,
    durationMs: Date.now() - startTime,
};

await Actor.setValue('OUTPUT', JSON.stringify(summary), { contentType: 'application/json' });

log.info('Earnings Call Scraper complete', {
    totalTranscripts,
    totalCompanies: targets.length,
    durationMs: summary.durationMs,
});

await Actor.exit();
