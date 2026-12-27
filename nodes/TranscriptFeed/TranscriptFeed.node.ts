import {
	NodeApiError,
	NodeConnectionTypes,
	NodeOperationError,
	type IDataObject,
	type IExecuteFunctions,
	type IHttpRequestOptions,
	type INodeExecutionData,
	type INodeProperties,
	type INodeType,
	type INodeTypeDescription,
	type JsonObject,
} from 'n8n-workflow';

const BASE_URL = 'https://transcriptfeed.com';
const MAX_BATCH_VIDEO_IDS = 100;

function parseVideoIdList(raw: string): string[] {
	return raw
		.split(/[\s,]+/u)
		.map((entry) => entry.trim())
		.filter((entry) => entry.length > 0);
}

function validateIdempotencyKey(raw: string, node: ReturnType<IExecuteFunctions['getNode']>, itemIndex: number): string {
	const key = raw.trim();
	if (!/^[\x21-\x7E]{1,128}$/.test(key)) {
		throw new NodeOperationError(
			node,
			'Idempotency-Key must be 1–128 printable ASCII characters with no spaces.',
			{ itemIndex },
		);
	}
	return key;
}

function validateTranscriptOptions(
	options: IDataObject,
	node: ReturnType<IExecuteFunctions['getNode']>,
	itemIndex: number,
): void {
	const format = (options.format as string | undefined) ?? 'json';
	const chunkTokens = options.chunk_tokens as number | undefined;
	const overlapTokens = options.overlap_tokens as number | undefined;
	const includeSegments = options.include_segments as boolean | undefined;
	const includeTimestamps = options.include_timestamps as string | undefined;

	if (chunkTokens !== undefined) {
		if (format !== 'json') {
			throw new NodeOperationError(node, 'chunk_tokens is only supported when format is json.', {
				itemIndex,
			});
		}
		if (!Number.isInteger(chunkTokens) || chunkTokens < 64 || chunkTokens > 4096) {
			throw new NodeOperationError(node, 'chunk_tokens must be an integer between 64 and 4096.', {
				itemIndex,
			});
		}
	}

	if (overlapTokens !== undefined) {
		if (chunkTokens === undefined) {
			throw new NodeOperationError(node, 'overlap_tokens requires chunk_tokens to be set.', {
				itemIndex,
			});
		}
		if (!Number.isInteger(overlapTokens) || overlapTokens < 0 || overlapTokens > 512) {
			throw new NodeOperationError(node, 'overlap_tokens must be an integer between 0 and 512.', {
				itemIndex,
			});
		}
		if (2 * overlapTokens >= chunkTokens) {
			throw new NodeOperationError(
				node,
				'2 * overlap_tokens must be strictly less than chunk_tokens.',
				{ itemIndex },
			);
		}
	}

	if (includeSegments === false && (format !== 'json' || chunkTokens === undefined)) {
		throw new NodeOperationError(
			node,
			'include_segments=false is only supported with format=json and chunk_tokens set.',
			{ itemIndex },
		);
	}

	if (
		includeTimestamps !== undefined &&
		includeTimestamps !== 'default' &&
		format !== 'text' &&
		format !== 'markdown'
	) {
		throw new NodeOperationError(
			node,
			'include_timestamps is only supported when format is text or markdown.',
			{ itemIndex },
		);
	}
}

function buildTranscriptParams(options: IDataObject): IDataObject {
	const params: IDataObject = {};
	if (typeof options.lang === 'string' && options.lang.trim()) {
		params.lang = options.lang.trim();
	}
	if (typeof options.format === 'string' && options.format) {
		params.format = options.format;
	}
	if (typeof options.strip_noise === 'boolean') {
		params.strip_noise = options.strip_noise;
	}
	if (options.include_timestamps === 'true') {
		params.include_timestamps = true;
	} else if (options.include_timestamps === 'false') {
		params.include_timestamps = false;
	}
	if (options.chunk_tokens !== undefined) {
		params.chunk_tokens = options.chunk_tokens;
	}
	if (options.overlap_tokens !== undefined) {
		params.overlap_tokens = options.overlap_tokens;
	}
	if (typeof options.include_segments === 'boolean') {
		params.include_segments = options.include_segments;
	}
	if (typeof options.stt_fallback === 'boolean') {
		params.stt_fallback = options.stt_fallback;
	}
	if (typeof options.fresh === 'boolean') {
		params.fresh = options.fresh;
	}
	return params;
}

const sharedTranscriptOptionProperties: INodeProperties[] = [
	{
		displayName: 'Language',
		name: 'lang',
		type: 'string',
		default: 'en',
		placeholder: 'en,auto',
		description:
			'BCP-47 caption language code, "auto", or comma-separated priority list (up to 5 entries, e.g. es,en or en,auto).',
	},
	{
		displayName: 'Format',
		name: 'format',
		type: 'options',
		options: [
			{ name: 'JSON', value: 'json' },
			{ name: 'Markdown', value: 'markdown' },
			{ name: 'SRT', value: 'srt' },
			{ name: 'Plain Text', value: 'text' },
		],
		default: 'json',
		description: 'Output format for returned captions.',
	},
	{
		displayName: 'Strip Noise',
		name: 'strip_noise',
		type: 'boolean',
		default: false,
		description:
			'Whether to remove bracketed non-speech cues such as [Music] and [Applause] before formatting or chunking.',
	},
	{
		displayName: 'Include Timestamps',
		name: 'include_timestamps',
		type: 'options',
		options: [
			{ name: 'Default', value: 'default' },
			{ name: 'True', value: 'true' },
			{ name: 'False', value: 'false' },
		],
		default: 'default',
		description:
			'Include timestamps in text (default false) or markdown (default true). Rejected on json and srt.',
	},
	{
		displayName: 'Chunk Tokens',
		name: 'chunk_tokens',
		type: 'number',
		typeOptions: { minValue: 64, maxValue: 4096, numberPrecision: 0 },
		default: 512,
		description:
			'Generate deterministic chapter-aware RAG chunks targeting this approximate token budget (json format only).',
	},
	{
		displayName: 'Overlap Tokens',
		name: 'overlap_tokens',
		type: 'number',
		typeOptions: { minValue: 0, maxValue: 512, numberPrecision: 0 },
		default: 64,
		description:
			'Approximate token overlap between consecutive chunks (requires Chunk Tokens; 2 * overlap_tokens < chunk_tokens).',
	},
	{
		displayName: 'Include Segments',
		name: 'include_segments',
		type: 'boolean',
		default: true,
		description:
			'Whether to include raw cue segments in json responses. Set false only with format=json and Chunk Tokens set.',
	},
	{
		displayName: 'STT Fallback',
		name: 'stt_fallback',
		type: 'boolean',
		default: false,
		description:
			'Whether to opt into Whisper AI speech-to-text when captions are missing (paid packs only; 6 cr/min, 0.1 cr/s, 10s min, <=45m; requires a single explicit language code).',
	},
	{
		displayName: 'Fresh (Bypass Cache)',
		name: 'fresh',
		type: 'boolean',
		default: false,
		description: 'Whether to skip cached snapshots and perform live extraction.',
	},
	{
		displayName: 'Idempotency Key',
		name: 'idempotencyKey',
		type: 'string',
		default: '',
		description:
			'Optional Idempotency-Key header (1–128 printable ASCII chars) to replay terminal 2xx/4xx responses for 24h without double-charging.',
	},
];

export class TranscriptFeed implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'TranscriptFeed',
		name: 'transcriptFeed',
		icon: {
			light: 'file:transcriptfeed.svg',
			dark: 'file:transcriptfeed.dark.svg',
		},
		group: ['transform'],
		version: 1,
		subtitle: '={{$parameter["resource"] + ": " + $parameter["operation"]}}',
		description:
			'Extract YouTube transcripts, chapter-aware RAG chunks, batch jobs, video metadata, channel RSS, playlists, search results, and comments via TranscriptFeed.',
		defaults: {
			name: 'TranscriptFeed',
		},
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		usableAsTool: true,
		credentials: [
			{
				name: 'transcriptFeedApi',
				required: true,
			},
		],
		properties: [
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				options: [
					{ name: 'Channel', value: 'channel' },
					{ name: 'Comment', value: 'comments' },
					{ name: 'Playlist', value: 'playlist' },
					{ name: 'Search', value: 'search' },
					{ name: 'Transcript', value: 'transcript' },
					{ name: 'Video', value: 'video' },
				],
				default: 'transcript',
			},

			// Operations
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['transcript'] } },
				options: [
					{
						name: 'Get',
						value: 'get',
						action: 'Get video transcript',
						description: 'GET /v1/youtube/transcript (1 cr live, 0.5 cr cached)',
					},
					{
						name: 'Batch',
						value: 'batch',
						action: 'Batch get transcripts',
						description:
							'POST /v1/youtube/transcripts/batch (up to 100 videos, 10 max on Trial; 0 cr discovery)',
					},
				],
				default: 'get',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['video'] } },
				options: [
					{
						name: 'Get Metadata',
						value: 'get',
						action: 'Get video metadata',
						description: 'GET /v1/youtube/video (1 cr live, 0.5 cr cached)',
					},
				],
				default: 'get',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['channel'] } },
				options: [
					{
						name: 'Get Latest (RSS)',
						value: 'getLatest',
						action: 'Get latest channel uploads via RSS',
						description: 'GET /v1/youtube/channel/latest (0 cr within daily caps)',
					},
					{
						name: 'List Videos',
						value: 'listVideos',
						action: 'List paginated channel videos',
						description: 'GET /v1/youtube/channel/videos (1 cr live, 0.5 cr cached)',
					},
				],
				default: 'getLatest',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['playlist'] } },
				options: [
					{
						name: 'Get Videos',
						value: 'get',
						action: 'Get playlist videos',
						description: 'GET /v1/youtube/playlist (1 cr live, 0.5 cr cached)',
					},
				],
				default: 'get',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['search'] } },
				options: [
					{
						name: 'Search Videos',
						value: 'videos',
						action: 'Search YouTube videos',
						description: 'GET /v1/youtube/search (1 cr live, 0.5 cr cached)',
					},
				],
				default: 'videos',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['comments'] } },
				options: [
					{
						name: 'Get Comments',
						value: 'get',
						action: 'Get top-level video comments',
						description: 'GET /v1/youtube/comments (1 cr live, 0.5 cr cached, 0 cr disabled)',
					},
				],
				default: 'get',
			},

			// Shared primary fields
			{
				displayName: 'Video ID or URL',
				name: 'video',
				type: 'string',
				required: true,
				default: '',
				placeholder: 'M7lc1UVf-VE',
				description: '11-character YouTube video ID or canonical YouTube URL.',
				displayOptions: {
					show: {
						resource: ['transcript', 'video', 'comments'],
						operation: ['get'],
					},
				},
			},
			{
				displayName: 'Channel',
				name: 'channel',
				type: 'string',
				required: true,
				default: '',
				placeholder: '@GoogleDevelopers',
				description: 'Channel ID (UC...), @handle, or YouTube channel URL.',
				displayOptions: {
					show: {
						resource: ['channel'],
						operation: ['getLatest', 'listVideos'],
					},
				},
			},
			{
				displayName: 'Playlist ID or URL',
				name: 'playlist',
				type: 'string',
				required: true,
				default: '',
				placeholder: 'PLrAXtmErZgOeiKm4sgNOknGvNjby9efdf',
				description: 'YouTube playlist ID or URL containing a list parameter.',
				displayOptions: {
					show: {
						resource: ['playlist'],
						operation: ['get'],
					},
				},
			},
			{
				displayName: 'Query',
				name: 'q',
				type: 'string',
				required: true,
				default: '',
				placeholder: 'rag chunking tutorial',
				description: 'Search keyword or phrase (1–300 characters).',
				displayOptions: {
					show: {
						resource: ['search'],
						operation: ['videos'],
					},
				},
			},

			// Batch source selection
			{
				displayName: 'Batch Source',
				name: 'batchSource',
				type: 'options',
				options: [
					{ name: 'Video IDs / URLs', value: 'video_ids' },
					{ name: 'Playlist', value: 'playlist' },
					{ name: 'Channel Tab', value: 'channel' },
				],
				default: 'video_ids',
				description: 'Choose exactly one mutually exclusive batch source.',
				displayOptions: {
					show: {
						resource: ['transcript'],
						operation: ['batch'],
					},
				},
			},
			{
				displayName: 'Video IDs or URLs',
				name: 'videoIds',
				type: 'string',
				required: true,
				default: '',
				placeholder: 'M7lc1UVf-VE, jNQXAC9IVRw',
				description:
					'Comma- or whitespace-separated list of 1–100 YouTube video IDs or URLs (10 max on Trial).',
				displayOptions: {
					show: {
						resource: ['transcript'],
						operation: ['batch'],
						batchSource: ['video_ids'],
					},
				},
			},
			{
				displayName: 'Playlist ID or URL',
				name: 'batchPlaylist',
				type: 'string',
				required: true,
				default: '',
				placeholder: 'PLrAXtmErZgOeiKm4sgNOknGvNjby9efdf',
				description: 'YouTube playlist ID or URL to expand synchronously (0 cr discovery).',
				displayOptions: {
					show: {
						resource: ['transcript'],
						operation: ['batch'],
						batchSource: ['playlist'],
					},
				},
			},
			{
				displayName: 'Channel',
				name: 'batchChannel',
				type: 'string',
				required: true,
				default: '',
				placeholder: '@GoogleDevelopers',
				description: 'Channel ID (UC...), @handle, or URL to expand synchronously (0 cr discovery).',
				displayOptions: {
					show: {
						resource: ['transcript'],
						operation: ['batch'],
						batchSource: ['channel'],
					},
				},
			},

			// Transcript: get options
			{
				displayName: 'Options',
				name: 'transcriptOptions',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				displayOptions: {
					show: {
						resource: ['transcript'],
						operation: ['get'],
					},
				},
				options: sharedTranscriptOptionProperties,
			},

			// Transcript: batch options
			{
				displayName: 'Options',
				name: 'batchOptions',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				displayOptions: {
					show: {
						resource: ['transcript'],
						operation: ['batch'],
					},
				},
				options: [
					...sharedTranscriptOptionProperties,
					{
						displayName: 'Channel Tab',
						name: 'tab',
						type: 'options',
						options: [
							{ name: 'Videos', value: 'videos' },
							{ name: 'Shorts', value: 'shorts' },
							{ name: 'Streams', value: 'streams' },
						],
						default: 'videos',
						description: 'Channel tab when Batch Source is Channel Tab.',
					},
					{
						displayName: 'Channel Sort',
						name: 'sort',
						type: 'options',
						options: [
							{ name: 'Latest', value: 'latest' },
							{ name: 'Popular', value: 'popular' },
							{ name: 'Oldest', value: 'oldest' },
						],
						default: 'latest',
						description: 'Channel sort order when Batch Source is Channel Tab.',
					},
					{
						displayName: 'Limit',
						name: 'limit',
						type: 'number',
						typeOptions: { minValue: 1, maxValue: 100, numberPrecision: 0 },
						default: 25,
						description:
							'Maximum unique videos to expand from Playlist or Channel Tab (1–100). Rejected with Video IDs.',
					},
					{
						displayName: 'Max STT Credits',
						name: 'max_stt_credits',
						type: 'number',
						typeOptions: { minValue: 0.1 },
						default: 50,
						description:
							'Hard cumulative STT credit ceiling for this batch (defaults to 50 cr ≈ 8m 20s).',
					},
				],
			},

			// Video options
			{
				displayName: 'Options',
				name: 'videoOptions',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				displayOptions: {
					show: {
						resource: ['video'],
						operation: ['get'],
					},
				},
				options: [
					{
						displayName: 'Fresh (Bypass Cache)',
						name: 'fresh',
						type: 'boolean',
						default: false,
						description: 'Whether to skip cached snapshots and fetch live metadata.',
					},
				],
			},

			// Channel latest options
			{
				displayName: 'Options',
				name: 'channelLatestOptions',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				displayOptions: {
					show: {
						resource: ['channel'],
						operation: ['getLatest'],
					},
				},
				options: [
					{
						displayName: 'Include Shorts',
						name: 'include_shorts',
						type: 'boolean',
						default: true,
						description: 'Whether to include YouTube Shorts entries in the returned feed.',
					},
					{
						displayName: 'Fresh (Bypass Cache)',
						name: 'fresh',
						type: 'boolean',
						default: false,
						description:
							'Whether to bypass cached RSS snapshots (60s cooldown per channel per account).',
					},
				],
			},

			// Channel list videos options
			{
				displayName: 'Options',
				name: 'channelVideosOptions',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				displayOptions: {
					show: {
						resource: ['channel'],
						operation: ['listVideos'],
					},
				},
				options: [
					{
						displayName: 'Tab',
						name: 'tab',
						type: 'options',
						options: [
							{ name: 'Videos', value: 'videos' },
							{ name: 'Shorts', value: 'shorts' },
							{ name: 'Streams', value: 'streams' },
						],
						default: 'videos',
					},
					{
						displayName: 'Sort',
						name: 'sort',
						type: 'options',
						options: [
							{ name: 'Latest', value: 'latest' },
							{ name: 'Popular', value: 'popular' },
							{ name: 'Oldest', value: 'oldest' },
						],
						default: 'latest',
					},
					{
						displayName: 'Limit',
						name: 'limit',
						type: 'number',
						typeOptions: { minValue: 1, maxValue: 50, numberPrecision: 0 },
						default: 25,
						description: 'Maximum items per page (1–50).',
					},
					{
						displayName: 'Cursor',
						name: 'cursor',
						type: 'string',
						default: '',
						description: 'Opaque pagination cursor from a previous page.',
					},
					{
						displayName: 'Fresh (Bypass Cache)',
						name: 'fresh',
						type: 'boolean',
						default: false,
					},
				],
			},

			// Playlist options
			{
				displayName: 'Options',
				name: 'playlistOptions',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				displayOptions: {
					show: {
						resource: ['playlist'],
						operation: ['get'],
					},
				},
				options: [
					{
						displayName: 'Limit',
						name: 'limit',
						type: 'number',
						typeOptions: { minValue: 1, maxValue: 100, numberPrecision: 0 },
						default: 50,
						description: 'Maximum items per page (1–100).',
					},
					{
						displayName: 'Cursor',
						name: 'cursor',
						type: 'string',
						default: '',
						description: 'Opaque pagination cursor from a previous page.',
					},
					{
						displayName: 'Fresh (Bypass Cache)',
						name: 'fresh',
						type: 'boolean',
						default: false,
					},
				],
			},

			// Search options
			{
				displayName: 'Options',
				name: 'searchOptions',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				displayOptions: {
					show: {
						resource: ['search'],
						operation: ['videos'],
					},
				},
				options: [
					{
						displayName: 'Type',
						name: 'type',
						type: 'options',
						options: [
							{ name: 'Video', value: 'video' },
							{ name: 'Shorts', value: 'shorts' },
						],
						default: 'video',
					},
					{
						displayName: 'Sort',
						name: 'sort',
						type: 'options',
						options: [
							{ name: 'Relevance', value: 'relevance' },
							{ name: 'Views', value: 'views' },
						],
						default: 'relevance',
					},
					{
						displayName: 'Upload Date',
						name: 'upload_date',
						type: 'options',
						options: [
							{ name: 'Hour', value: 'hour' },
							{ name: 'Today', value: 'today' },
							{ name: 'Week', value: 'week' },
							{ name: 'Month', value: 'month' },
							{ name: 'Year', value: 'year' },
						],
						default: 'month',
					},
					{
						displayName: 'Duration',
						name: 'duration',
						type: 'options',
						options: [
							{ name: 'Short (<3m)', value: 'short' },
							{ name: 'Medium (3–20m)', value: 'medium' },
							{ name: 'Long (>20m)', value: 'long' },
						],
						default: 'medium',
					},
					{
						displayName: 'Limit',
						name: 'limit',
						type: 'number',
						typeOptions: { minValue: 1, maxValue: 25, numberPrecision: 0 },
						default: 20,
						description: 'Maximum items per page (1–25).',
					},
					{
						displayName: 'Cursor',
						name: 'cursor',
						type: 'string',
						default: '',
						description: 'Opaque pagination cursor from a previous page.',
					},
					{
						displayName: 'Fresh (Bypass Cache)',
						name: 'fresh',
						type: 'boolean',
						default: false,
					},
				],
			},

			// Comments options
			{
				displayName: 'Options',
				name: 'commentsOptions',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				displayOptions: {
					show: {
						resource: ['comments'],
						operation: ['get'],
					},
				},
				options: [
					{
						displayName: 'Sort',
						name: 'sort',
						type: 'options',
						options: [
							{ name: 'Top', value: 'top' },
							{ name: 'Newest', value: 'newest' },
						],
						default: 'top',
					},
					{
						displayName: 'Limit',
						name: 'limit',
						type: 'number',
						typeOptions: { minValue: 1, maxValue: 50, numberPrecision: 0 },
						default: 20,
						description: 'Maximum top-level comments per page (1–50).',
					},
					{
						displayName: 'Cursor',
						name: 'cursor',
						type: 'string',
						default: '',
						description: 'Opaque pagination cursor from a previous page.',
					},
					{
						displayName: 'Fresh (Bypass Cache)',
						name: 'fresh',
						type: 'boolean',
						default: false,
					},
				],
			},
		],
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];

		for (let i = 0; i < items.length; i++) {
			try {
				const resource = this.getNodeParameter('resource', i) as string;
				const operation = this.getNodeParameter('operation', i) as string;
				const key = `${resource}:${operation}`;

				let req: IHttpRequestOptions;
				let textFormatMeta: { video: string; format: string } | null = null;

				if (key === 'transcript:get') {
					const video = (this.getNodeParameter('video', i) as string).trim();
					if (!video) {
						throw new NodeOperationError(this.getNode(), 'Video ID or URL is required.', {
							itemIndex: i,
						});
					}
					const options = this.getNodeParameter('transcriptOptions', i, {}) as IDataObject;
					validateTranscriptOptions(options, this.getNode(), i);
					const format = (options.format as string | undefined) ?? 'json';
					const headers: IDataObject = {};
					if (typeof options.idempotencyKey === 'string' && options.idempotencyKey.trim()) {
						headers['Idempotency-Key'] = validateIdempotencyKey(
							options.idempotencyKey,
							this.getNode(),
							i,
						);
					}
					req = {
						method: 'GET',
						url: `${BASE_URL}/v1/youtube/transcript`,
						qs: { video, ...buildTranscriptParams(options) },
						headers,
						json: format === 'json',
					};
					if (format !== 'json') {
						textFormatMeta = { video, format };
					}
				} else if (key === 'transcript:batch') {
					const batchSource = this.getNodeParameter('batchSource', i) as string;
					const options = this.getNodeParameter('batchOptions', i, {}) as IDataObject;
					validateTranscriptOptions(options, this.getNode(), i);

					const body: IDataObject = { ...buildTranscriptParams(options) };
					if (batchSource === 'video_ids') {
						const rawIds = this.getNodeParameter('videoIds', i) as string;
						const ids = parseVideoIdList(rawIds);
						if (ids.length === 0 || ids.length > MAX_BATCH_VIDEO_IDS) {
							throw new NodeOperationError(
								this.getNode(),
								`Provide between 1 and ${MAX_BATCH_VIDEO_IDS} video IDs or URLs.`,
								{ itemIndex: i },
							);
						}
						if (options.limit !== undefined) {
							throw new NodeOperationError(
								this.getNode(),
								'limit cannot be combined with Video IDs batch source.',
								{ itemIndex: i },
							);
						}
						body.video_ids = ids;
					} else if (batchSource === 'playlist') {
						const playlist = (this.getNodeParameter('batchPlaylist', i) as string).trim();
						if (!playlist) {
							throw new NodeOperationError(this.getNode(), 'Playlist ID or URL is required.', {
								itemIndex: i,
							});
						}
						body.playlist = playlist;
						if (options.limit !== undefined) body.limit = options.limit;
					} else if (batchSource === 'channel') {
						const channel = (this.getNodeParameter('batchChannel', i) as string).trim();
						if (!channel) {
							throw new NodeOperationError(this.getNode(), 'Channel reference is required.', {
								itemIndex: i,
							});
						}
						body.channel = channel;
						if (typeof options.tab === 'string') body.tab = options.tab;
						if (typeof options.sort === 'string') body.sort = options.sort;
						if (options.limit !== undefined) body.limit = options.limit;
					} else {
						throw new NodeOperationError(
							this.getNode(),
							`Unsupported batch source: ${batchSource}`,
							{ itemIndex: i },
						);
					}

					if (options.max_stt_credits !== undefined) {
						const maxStt = options.max_stt_credits as number;
						if (typeof maxStt !== 'number' || !Number.isFinite(maxStt) || maxStt <= 0) {
							throw new NodeOperationError(
								this.getNode(),
								'max_stt_credits must be a positive finite number.',
								{ itemIndex: i },
							);
						}
						body.max_stt_credits = maxStt;
					}

					const headers: IDataObject = { 'Content-Type': 'application/json' };
					if (typeof options.idempotencyKey === 'string' && options.idempotencyKey.trim()) {
						headers['Idempotency-Key'] = validateIdempotencyKey(
							options.idempotencyKey,
							this.getNode(),
							i,
						);
					}

					req = {
						method: 'POST',
						url: `${BASE_URL}/v1/youtube/transcripts/batch`,
						headers,
						body,
						json: true,
					};
				} else if (key === 'video:get') {
					const video = (this.getNodeParameter('video', i) as string).trim();
					if (!video) {
						throw new NodeOperationError(this.getNode(), 'Video ID or URL is required.', {
							itemIndex: i,
						});
					}
					const options = this.getNodeParameter('videoOptions', i, {}) as IDataObject;
					const qs: IDataObject = { video };
					if (typeof options.fresh === 'boolean') qs.fresh = options.fresh;
					req = {
						method: 'GET',
						url: `${BASE_URL}/v1/youtube/video`,
						qs,
						json: true,
					};
				} else if (key === 'channel:getLatest') {
					const channel = (this.getNodeParameter('channel', i) as string).trim();
					if (!channel) {
						throw new NodeOperationError(this.getNode(), 'Channel reference is required.', {
							itemIndex: i,
						});
					}
					const options = this.getNodeParameter('channelLatestOptions', i, {}) as IDataObject;
					const qs: IDataObject = { channel };
					if (typeof options.include_shorts === 'boolean') {
						qs.include_shorts = options.include_shorts;
					}
					if (typeof options.fresh === 'boolean') qs.fresh = options.fresh;
					req = {
						method: 'GET',
						url: `${BASE_URL}/v1/youtube/channel/latest`,
						qs,
						json: true,
					};
				} else if (key === 'channel:listVideos') {
					const channel = (this.getNodeParameter('channel', i) as string).trim();
					if (!channel) {
						throw new NodeOperationError(this.getNode(), 'Channel reference is required.', {
							itemIndex: i,
						});
					}
					const options = this.getNodeParameter('channelVideosOptions', i, {}) as IDataObject;
					const qs: IDataObject = { channel };
					if (typeof options.tab === 'string') qs.tab = options.tab;
					if (typeof options.sort === 'string') qs.sort = options.sort;
					if (options.limit !== undefined) qs.limit = options.limit;
					if (typeof options.cursor === 'string' && options.cursor.trim()) {
						qs.cursor = options.cursor.trim();
					}
					if (typeof options.fresh === 'boolean') qs.fresh = options.fresh;
					req = {
						method: 'GET',
						url: `${BASE_URL}/v1/youtube/channel/videos`,
						qs,
						json: true,
					};
				} else if (key === 'playlist:get') {
					const playlist = (this.getNodeParameter('playlist', i) as string).trim();
					if (!playlist) {
						throw new NodeOperationError(this.getNode(), 'Playlist ID or URL is required.', {
							itemIndex: i,
						});
					}
					const options = this.getNodeParameter('playlistOptions', i, {}) as IDataObject;
					const qs: IDataObject = { playlist };
					if (options.limit !== undefined) qs.limit = options.limit;
					if (typeof options.cursor === 'string' && options.cursor.trim()) {
						qs.cursor = options.cursor.trim();
					}
					if (typeof options.fresh === 'boolean') qs.fresh = options.fresh;
					req = {
						method: 'GET',
						url: `${BASE_URL}/v1/youtube/playlist`,
						qs,
						json: true,
					};
				} else if (key === 'search:videos') {
					const q = (this.getNodeParameter('q', i) as string).trim();
					if (!q) {
						throw new NodeOperationError(this.getNode(), 'Search query is required.', {
							itemIndex: i,
						});
					}
					const options = this.getNodeParameter('searchOptions', i, {}) as IDataObject;
					const qs: IDataObject = { q };
					if (typeof options.type === 'string') qs.type = options.type;
					if (typeof options.sort === 'string') qs.sort = options.sort;
					if (typeof options.upload_date === 'string') qs.upload_date = options.upload_date;
					if (typeof options.duration === 'string') qs.duration = options.duration;
					if (options.limit !== undefined) qs.limit = options.limit;
					if (typeof options.cursor === 'string' && options.cursor.trim()) {
						qs.cursor = options.cursor.trim();
					}
					if (typeof options.fresh === 'boolean') qs.fresh = options.fresh;
					req = {
						method: 'GET',
						url: `${BASE_URL}/v1/youtube/search`,
						qs,
						json: true,
					};
				} else if (key === 'comments:get') {
					const video = (this.getNodeParameter('video', i) as string).trim();
					if (!video) {
						throw new NodeOperationError(this.getNode(), 'Video ID or URL is required.', {
							itemIndex: i,
						});
					}
					const options = this.getNodeParameter('commentsOptions', i, {}) as IDataObject;
					const qs: IDataObject = { video };
					if (typeof options.sort === 'string') qs.sort = options.sort;
					if (options.limit !== undefined) qs.limit = options.limit;
					if (typeof options.cursor === 'string' && options.cursor.trim()) {
						qs.cursor = options.cursor.trim();
					}
					if (typeof options.fresh === 'boolean') qs.fresh = options.fresh;
					req = {
						method: 'GET',
						url: `${BASE_URL}/v1/youtube/comments`,
						qs,
						json: true,
					};
				} else {
					throw new NodeOperationError(this.getNode(), `Unsupported operation: ${key}`, {
						itemIndex: i,
					});
				}

				const response = await this.helpers.httpRequestWithAuthentication.call(
					this,
					'transcriptFeedApi',
					req,
				);

				if (textFormatMeta) {
					returnData.push({
						json: {
							video_id: textFormatMeta.video,
							format: textFormatMeta.format,
							content: typeof response === 'string' ? response : String(response),
						},
						pairedItem: { item: i },
					});
				} else {
					returnData.push({
						json: response as IDataObject,
						pairedItem: { item: i },
					});
				}
			} catch (error) {
				if (this.continueOnFail()) {
					returnData.push({
						json: {
							error: error instanceof Error ? error.message : String(error),
						},
						pairedItem: { item: i },
					});
					continue;
				}
				if (error instanceof NodeOperationError || error instanceof NodeApiError) {
					throw error;
				}
				throw new NodeApiError(this.getNode(), error as JsonObject, { itemIndex: i });
			}
		}

		return [returnData];
	}
}
