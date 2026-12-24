import { describe, expect, it } from 'vitest'
import { parse } from '../index'

describe("Parsing criterion", () => {
    it("should detect if the release is criterion", () => {
        const releaseName = "Uncut Gems (2019) Criterion (1080p BluRay x265 SDR DDP Atmos 7.1 English - DarQ HONE).mkv";

        expect(parse(releaseName)).toMatchObject({ criterion: true });
    });

    it("should not detect criterion when the release is not flagged as such", () => {
        const releaseName = "Better.Call.Saul.S03E04.CONVERT.720p.WEB.h264-TBS";

        expect(parse(releaseName)).not.toHaveProperty("criterion");
    });
});
