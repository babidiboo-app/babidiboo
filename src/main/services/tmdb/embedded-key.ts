// TMDB API Read Access Token (v4, scope api_read) that Radarr 5 embeds in its own source
// (NzbDrone.Common/Cloud/RadarrCloudRequestBuilder.cs). It covers movie and TV search and details.
// Used when the user gave no key of their own; their key (secret `tmdbKey`) wins. Never shown in the UI.
export const TMDB_EMBEDDED_TOKEN =
  'eyJ0eXAiOiJKV1QiLCJhbGciOiJIUzI1NiJ9.eyJhdWQiOiIxYTczNzMzMDE5NjFkMDNmOTdmODUzYTg3NmRkMTIxMiIsInN1YiI6IjU4NjRmNTkyYzNhMzY4MGFiNjAxNzUzNCIsInNjb3BlcyI6WyJhcGlfcmVhZCJdLCJ2ZXJzaW9uIjoxfQ.gh1BwogCCKOda6xj9FRMgAAj_RYKMMPC3oNlcBtlmwk'
