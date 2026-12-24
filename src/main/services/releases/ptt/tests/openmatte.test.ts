import { describe, expect, it } from 'vitest'
import { parse } from '../index'

describe("Parsing openmatte", () => {
    it("should detect if the release is Open Matte", () => {
        const releaseName = "Harry Potter and the Goblet of Fire (2005) Open Matte (1080p AMZN WEB-DL x265 HEVC 10bit AAC 5.1 MONOLITH)";

        expect(parse(releaseName)).toMatchObject({ openmatte: true });
    });

    it("should not detect extended when the release is not flagged as such", () => {
        const releaseName = "Better.Call.Saul.S03E04.CONVERT.720p.WEB.h264-TBS";

        expect(parse(releaseName)).not.toHaveProperty("openmatte");
    });
});
