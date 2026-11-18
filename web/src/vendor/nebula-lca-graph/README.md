# Nebula LCA graph components

These files are generated from the Apache-2.0 Nebula LCA source at the revision
recorded in `manifest.json`. Apply shared component changes in Nebula LCA.

From the Nebula One checkout, regenerate with
`python scripts/sync_lca_shared_graph.py PATH_TO_LCA FULL_LCA_COMMIT`.
Add `--check` to verify the snapshot. The generated source is committed so a
Nebula One build can run without a second checkout or an unpublished package.
