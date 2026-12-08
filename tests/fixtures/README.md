# Parser fixture provenance

These are reduced structural excerpts fetched on 2026-12-08 from public
Stack Overflow pages. Scripts, ads and irrelevant UI were removed; code syntax
highlighting was flattened while preserving its text. A fixture is not a full
page or a complete thread. All links and code are inert test data.

| Fixture | Original public source and attribution |
| --- | --- |
| `question.html` | https://stackoverflow.com/q/11227809, question by GManNickG; https://stackoverflow.com/a/11227902, answer by Mysticial and revision contributors; both page-declared CC BY-SA 4.0. Includes comments attributed in the fixture. Retrieved through the unattended local HTML helper. |
| `comments.html` | https://stackoverflow.com/posts/11227809/comments?includeDeleted=false, comments by Šimon Hrabec and contributors; individual dates/licenses retained. |
| `revisions.html` | https://stackoverflow.com/posts/11227902/revisions, revision 56 by Peter Cordes, 2024-03-04; displayed changes to Mysticial's answer. |
| `revision-source.html` | https://stackoverflow.com/revisions/c05edb0d-195a-4c66-9bb2-b60372f07489/view-source, same historical answer source, contributors and license as above. |
| `timeline.html` | https://stackoverflow.com/posts/11227902/timeline, public event rows and comments attributed inline. |
| `feed.xml` | https://stackoverflow.com/feeds/question/11227809, question by GManNickG and answer by Daniel Fischer. Feed license declaration and dates retained. Feed entry summaries are a separate source representation. |
| `tags.html` | https://stackoverflow.com/tags, excerpted JavaScript and Python community tag descriptions. |
| `tag-info.html` | https://stackoverflow.com/tags/python/info, excerpted community-maintained Python tag wiki. |
| `synonyms.html` | https://stackoverflow.com/tags/python/synonyms, public empty synonym table. |
| `user.html` | https://stackoverflow.com/users/22656/jon-skeet, public profile by Jon Skeet, reduced to identity/statistics and one profile paragraph. |

Stack Overflow content is licensed separately from this repository's MIT code.
Preserve author links and review the applicable content license when reusing it:
https://stackoverflow.com/help/licensing.
