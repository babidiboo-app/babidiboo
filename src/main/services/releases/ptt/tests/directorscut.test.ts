import { describe, expect, it } from 'vitest'
import { parse } from '../index'

describe("Parsing director's cut", () => {
    it("should detect director's cut spelled out", () => {
        expect(parse("Blade.Runner.1982.Directors.Cut.1080p.BluRay.x264-GRP")).toMatchObject({ title: "Blade Runner", directorscut: true });
        expect(parse("Kingdom of Heaven (2005) Director's Cut 2160p UHD BluRay")).toMatchObject({ title: "Kingdom of Heaven", directorscut: true });
        expect(parse("Watchmen 2009 DIRECTORS CUT 720p BRRip")).toMatchObject({ directorscut: true });
    });

    it("should detect a bare DC after the year", () => {
        expect(parse("Batman.v.Superman.2016.DC.1080p.WEB-DL.H264")).toMatchObject({ title: "Batman v Superman", directorscut: true });
    });

    it("should not take a title starting with DC for a director's cut", () => {
        expect(parse("DC.League.of.Super-Pets.2022.1080p.WEB-DL.x264")).not.toHaveProperty("directorscut");
    });
});
