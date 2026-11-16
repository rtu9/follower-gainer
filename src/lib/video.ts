/** Future extension: creator consent, rights-cleared source assets, and synthetic-content labeling required. */
export interface VideoConcept { trendId: string; sourceUrl: string; personaDescription: string; script: string }
export interface GeneratedVideo { url: string; mimeType: "video/mp4" | "video/webm"; disclosedAsSynthetic: boolean }
export interface VideoProvider { generate(concept: VideoConcept): Promise<GeneratedVideo> }
// LiteLLM routes language-model requests; video generation requires an actual video model/provider.
