// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { parseKva, parseXml, stripRtf } from './kva';

// Synthetic KVA authored for this test from the format structure:
// 1000x500 image, 60 fps, 1500 timebase units per frame, so a
// timestamp of 90000 is frame 60 = 1.0 s.
const FIXTURE = `<?xml version="1.0" encoding="utf-8"?>
<KinoveaVideoAnalysis>
  <FormatVersion>2.1</FormatVersion>
  <Producer>Kinovea.test</Producer>
  <OriginalFilename>match</OriginalFilename>
  <ImageSize>1000;500</ImageSize>
  <AverageTimeStampsPerFrame>1500</AverageTimeStampsPerFrame>
  <CaptureFramerate>60</CaptureFramerate>
  <VideoFramerate>60</VideoFramerate>
  <FirstTimeStamp>0</FirstTimeStamp>
  <Calibration>
    <CalibrationPlane>
      <Size>18;9</Size>
      <Quadrilateral>
        <A>100;50</A><B>900;50</B><C>950;450</C><D>50;450</D>
      </Quadrilateral>
    </CalibrationPlane>
    <Unit>Meters</Unit>
  </Calibration>
  <Keyframes>
    <Keyframe id="kf1">
      <Timestamp>90000</Timestamp>
      <Name>Attack</Name>
      <Comment>Watch the elbow</Comment>
      <Drawings>
        <Line id="d1" name="arm">
          <Start>100;250</Start><End>400;250</End>
          <DrawingStyle>
            <Color Key="color"><Value>255;255;0;0</Value></Color>
            <PenSize Key="pen size"><Value>4</Value></PenSize>
            <Arrows Key="arrows"><Value>EndArrow</Value></Arrows>
          </DrawingStyle>
          <InfosFading>
            <Enabled>true</Enabled><AlwaysVisible>false</AlwaysVisible>
            <OpaqueFrames>30</OpaqueFrames><Frames>30</Frames>
          </InfosFading>
        </Line>
        <Angle id="d2">
          <PointO>500;250</PointO><PointA>500;50</PointA><PointB>800;250</PointB>
          <InfosFading><Enabled>false</Enabled><AlwaysVisible>true</AlwaysVisible></InfosFading>
        </Angle>
        <Circle id="d3"><Origin>500;250</Origin><Radius>50</Radius></Circle>
        <CrossMark id="d4"><CenterPoint>250;125</CenterPoint></CrossMark>
        <Label id="d5"><Text>Ball here</Text><Position>600;100</Position></Label>
        <Pencil id="d6">
          <PointList Count="3">
            <Point>0;0</Point><Point>100;50</Point><Point>200;0</Point>
          </PointList>
        </Pencil>
        <Rectangle id="d7">
          <PointUpperLeft>100;100</PointUpperLeft>
          <PointUpperRight>300;100</PointUpperRight>
          <PointLowerRight>300;200</PointLowerRight>
          <PointLowerLeft>100;200</PointLowerLeft>
        </Rectangle>
        <GenericPosture id="d8" name="posture">
          <ToolId>00000000-0000-0000-0000-000000000001</ToolId>
          <Positions><Point>100;100</Point><Point>200;200</Point><Point>300;100</Point></Positions>
        </GenericPosture>
        <Bitmap id="d9"><File>sticker.png</File></Bitmap>
      </Drawings>
    </Keyframe>
  </Keyframes>
  <Chronos>
    <Chrono id="c1" name="rally">
      <Position>900;50</Position>
      <Values>
        <Visible>90000</Visible><Invisible>270000</Invisible>
        <StartCounting>90000</StartCounting><StopCounting>180000</StopCounting>
      </Values>
    </Chrono>
    <Counter id="c2" name="touches">
      <Position>900;100</Position>
      <Values>
        <Visible>0</Visible><Invisible>-1</Invisible>
        <Beats><Beat>0</Beat><Beat>90000</Beat><Beat>180000</Beat></Beats>
      </Values>
    </Counter>
  </Chronos>
  <Tracks>
    <Track id="t1" name="ball">
      <IsVisible>true</IsVisible>
      <TrackPointList Count="2">
        <TrackPoint>100;100;0;10</TrackPoint>
        <TrackPoint>200;150;90000;10</TrackPoint>
      </TrackPointList>
    </Track>
  </Tracks>
  <Spotlights>
    <Spotlight id="s1"><Time>90000</Time><Center>500;250</Center><Radius>80</Radius></Spotlight>
  </Spotlights>
  <Trackability>
    <TrackableDrawing id="d1"><TrackablePoint key="a" /></TrackableDrawing>
  </Trackability>
</KinoveaVideoAnalysis>`;

describe('KVA import', () => {
  it('rejects non-KVA documents', () => {
    expect(parseKva('<html></html>')).toBeNull();
    expect(parseKva('not xml')).toBeNull();
    expect(parseXml('<a x="1">text<b/></a>')?.children[0]?.name).toBe('b');
  });

  it('converts timebase timestamps and pixel geometry', () => {
    const result = parseKva(FIXTURE);
    expect(result).not.toBeNull();
    expect(result?.imageWidth).toBe(1000);
    expect(result?.fps).toBe(60);
    expect(result?.keyframes).toHaveLength(1);
    expect(result?.keyframes[0]?.time).toBeCloseTo(1, 6);
    expect(result?.keyframes[0]?.comment).toContain('Attack');
    expect(result?.keyframes[0]?.comment).toContain('Watch the elbow');
  });

  it('maps drawings with style and fading windows', () => {
    const result = parseKva(FIXTURE);
    const byType = (type: string) =>
      result?.annotations.filter((a) => a.type === type) ?? [];
    const arrow = byType('arrow')[0];
    expect(arrow?.points).toEqual([
      { x: 0.1, y: 0.5 },
      { x: 0.4, y: 0.5 },
    ]);
    expect(arrow?.color).toBe('#ff0000');
    expect(arrow?.lineWidth).toBe(4);
    // 30 opaque + 30 fading frames at 60 fps = 1 s each side.
    expect(arrow?.time).toBeCloseTo(0, 6);
    expect(arrow?.endTime).toBeCloseTo(2, 6);
    const angle = byType('angle')[0];
    expect(angle?.points[1]).toEqual({ x: 0.5, y: 0.5 });
    expect(angle?.endTime).toBeNull();
    expect(byType('ellipse').length).toBeGreaterThanOrEqual(2); // circle + spotlight
    expect(byType('cross')[0]?.points[0]).toEqual({ x: 0.25, y: 0.25 });
    expect(byType('text').some((a) => a.text === 'Ball here')).toBe(true);
    expect(byType('freehand')[0]?.points).toHaveLength(3);
    expect(byType('rectangle')[0]?.points).toEqual([
      { x: 0.1, y: 0.2 },
      { x: 0.3, y: 0.4 },
    ]);
  });

  it('maps chronos, counter, tracks and posture points', () => {
    const result = parseKva(FIXTURE);
    const stopwatch = result?.annotations.find((a) => a.type === 'stopwatch');
    expect(stopwatch?.stopwatchStart).toBeCloseTo(1, 6);
    expect(stopwatch?.stopwatchEnd).toBeCloseTo(2, 6);
    expect(stopwatch?.text).toBe('rally');
    const counter = result?.annotations.find((a) => a.type === 'counter');
    expect(counter?.counterValue).toBe(3);
    expect(result?.tracks).toHaveLength(1);
    expect(result?.tracks[0]?.name).toBe('ball');
    expect(result?.tracks[0]?.samples[1]).toMatchObject({
      time: 1,
      point: { x: 0.2, y: 0.3 },
    });
    expect(result?.customTools).toHaveLength(1);
    expect(result?.customTools[0]?.points).toHaveLength(3);
  });

  it('imports plane calibration and reports skipped items honestly', () => {
    const result = parseKva(FIXTURE);
    expect(result?.plane).toEqual({ presetId: 'custom', width: 18, height: 9 });
    expect(result?.calibration).toHaveLength(4);
    expect(result?.calibration[0]).toMatchObject({
      targetId: 'corner-0-0',
      image: { x: 0.1, y: 0.1 },
      plane: { x: 0, y: 0 },
    });
    expect(result?.imported.Keyframe).toBe(1);
    expect(result?.imported.Line).toBe(1);
    const skipped = result?.skipped ?? [];
    expect(skipped).toContainEqual({ type: 'Bitmap', count: 1, reason: 'unsupported' });
    expect(skipped).toContainEqual({
      type: 'GenericPosture',
      count: 1,
      reason: 'noDefinition',
    });
    expect(skipped).toContainEqual({
      type: 'TrackableDrawing',
      count: 1,
      reason: 'frozenTracked',
    });
  });

  it('accepts 2.0 spellings and line calibration', () => {
    const legacy = `<?xml version="1.0"?>
<KinoveaVideoAnalysis>
  <FormatVersion>2.0</FormatVersion>
  <ImageSize>640;480</ImageSize>
  <AverageTimeStampsPerFrame>1000</AverageTimeStampsPerFrame>
  <VideoFramerate>25</VideoFramerate>
  <Calibration>
    <CalibrationLine>
      <Length>243</Length>
      <Segment><A>320;100</A><B>320;340</B></Segment>
    </CalibrationLine>
    <Unit>Centimeters</Unit>
  </Calibration>
  <Keyframes>
    <Keyframe>
      <Position UserTime="0:00:01:00">25000</Position>
      <Title>Old</Title>
      <Comment>{\\rtf1\\ansi Hello\\par world}</Comment>
      <Drawings>
        <CrossMark><CenterPoint>320;240</CenterPoint></CrossMark>
      </Drawings>
    </Keyframe>
  </Keyframes>
</KinoveaVideoAnalysis>`;
    const result = parseKva(legacy);
    expect(result?.lineCalibration?.meters).toBeCloseTo(2.43, 6);
    expect(result?.keyframes[0]?.time).toBeCloseTo(1, 6);
    expect(result?.keyframes[0]?.comment).toContain('Hello');
    expect(result?.annotations[0]?.type).toBe('cross');
  });

  it('strips RTF comments', () => {
    expect(stripRtf('{\\rtf1\\ansi Hello\\par world}')).toContain('Hello');
    expect(stripRtf('plain')).toBe('plain');
  });
});
