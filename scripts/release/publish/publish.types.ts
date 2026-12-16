/**
 * The fields the release script reads from the repository API.
 */
export type Release = {
  /**
   * The release's numeric ID, used in the API paths that edit it and its assets.
   */
  readonly id: number;
  /**
   * The release page shown to people.
   */
  readonly html_url: string;
  /**
   * The files attached to the release.
   */
  readonly assets: readonly ReleaseAsset[];
};

/**
 * A file attached to a release.
 */
export type ReleaseAsset = {
  /**
   * The asset's numeric ID, used to delete it before uploading a new build.
   */
  readonly id: number;
  /**
   * The file name (`opencode-plugin-antigravity-acp-0.2.1.js`).
   */
  readonly name: string;
};
