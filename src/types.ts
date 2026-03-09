export interface ActorInput {
    tickers: string[];
    companyNames: string[];
    cikNumbers: string[];

    // Filter config
    quarters: string[];
    fiscalYears: number[];
    maxTranscriptsPerCompany: number;
    dateFrom: string | null;
    dateTo: string | null;

    // Source config
    sources: SourceName[];
    preferredSource: SourceName;

    // Parsing config
    extractMetrics: boolean;
    extractForwardLooking: boolean;
    includeFullText: boolean;
    splitBySpeaker: boolean;

    // Proxy config
    proxyConfiguration: ProxyConfig;
}

export type SourceName = 'seeking_alpha' | 'motley_fool' | 'sec_edgar';

export interface ProxyConfig {
    useApifyProxy?: boolean;
    apifyProxyGroups?: string[];
    proxyUrls?: string[];
}

export interface TranscriptSpeakerSegment {
    speaker: string;
    title: string;
    affiliation: string;
    text: string;
}

export interface QAExchange {
    questionSpeaker: string;
    questionAffiliation: string;
    questionText: string;
    answerSpeaker: string;
    answerTitle: string;
    answerText: string;
}

export interface TranscriptSections {
    operatorIntro: string | null;
    preparedRemarks: TranscriptSpeakerSegment[];
    questionAndAnswer: QAExchange[];
    closingRemarks: string | null;
}

export interface TranscriptData {
    fullText: string | null;
    wordCount: number;
    sections: TranscriptSections;
}

export interface Participant {
    name: string;
    title: string | null;
    affiliation: string;
    role: 'executive' | 'analyst' | 'operator';
}

export interface FinancialMetric {
    name: 'revenue' | 'eps' | 'gross_margin' | 'operating_income' | 'net_income' | 'guidance' | 'other';
    value: string;
    period: string | null;
    context: string;
}

export interface ForwardLookingStatement {
    statement: string;
    speaker: string;
    category: 'guidance' | 'outlook' | 'expectation' | 'target';
}

export interface TranscriptResult {
    ticker: string;
    companyName: string;
    cik: string | null;
    quarter: string;
    fiscalYear: number;
    callDate: string;
    callType: 'earnings' | 'guidance' | 'special';
    source: SourceName;
    sourceUrl: string;
    transcript: TranscriptData;
    participants: Participant[];
    metrics: FinancialMetric[];
    forwardLookingStatements: ForwardLookingStatement[];
    scrapedAt: string;
    errors: string[];
}

export interface CompanySummary {
    ticker: string;
    companyName: string;
    transcriptsFound: number;
    quartersAvailable: string[];
}

export interface RunSummary {
    totalTranscriptsScraped: number;
    totalCompaniesSearched: number;
    totalErrors: number;
    companySummary: CompanySummary[];
    sourceBreakdown: Record<SourceName, number>;
    durationMs: number;
}

/** Known ticker → company name map for fast resolution */
export interface CompanyInfo {
    name: string;
    cik?: string;
}
