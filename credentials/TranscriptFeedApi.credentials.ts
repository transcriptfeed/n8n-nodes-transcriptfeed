import type {
	IAuthenticateGeneric,
	ICredentialTestRequest,
	ICredentialType,
	Icon,
	INodeProperties,
} from 'n8n-workflow';

export class TranscriptFeedApi implements ICredentialType {
	name = 'transcriptFeedApi';

	displayName = 'TranscriptFeed API';

	icon: Icon = {
		light: 'file:../nodes/TranscriptFeed/transcriptfeed.svg',
		dark: 'file:../nodes/TranscriptFeed/transcriptfeed.dark.svg',
	};

	documentationUrl = 'https://transcriptfeed.com/docs';

	properties: INodeProperties[] = [
		{
			displayName: 'API Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: {
				password: true,
			},
			default: '',
			required: true,
			placeholder: 'tf_...',
			description:
				'Your TranscriptFeed API key (starts with tf_). Create and manage keys at https://transcriptfeed.com/dashboard/keys.',
		},
	];

	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: {
			headers: {
				Authorization: '=Bearer {{$credentials.apiKey}}',
			},
		},
	};

	// GET /v1/account costs 0 credits and verifies key validity and active tier.
	test: ICredentialTestRequest = {
		request: {
			baseURL: 'https://transcriptfeed.com',
			url: '/v1/account',
			method: 'GET',
		},
	};
}
