export type Decision='KEEP_A'|'KEEP_B'|'KEEP_BOTH'|'MERGE'|'SKIP'|'REVIEW';
export type MatchType='EXACT_SAME_PATH'|'EXACT_DIFFERENT_PATH'|'NORMALIZED'|'SIMILAR'|'A_ONLY'|'B_ONLY';
export interface FileInfo { path:string; size:number; mtimeMs:number; sha256:string; normalizedSha256?:string; markdown:boolean; headings:string[]; wikilinks:string[]; markdownLinks:string[]; }
export interface Match { id:string; a?:FileInfo; b?:FileInfo; type:MatchType; similarity?:number; recommendation:Decision; decision:Decision; }
export interface MergeOptions { vaultA:string; vaultB:string; output:string; decisions:Match[]; }
export interface ValidationResult { totalFiles:number; markdownFiles:number; brokenWikilinks:string[]; brokenMarkdownLinks:string[]; }
