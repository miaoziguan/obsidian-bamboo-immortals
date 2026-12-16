// 共享状态单主（解耦 B5 / 复盘 4.2）：_notes/_geo/_spatial/_mountedCards/_links/_selected/_canvasOffset/_mode
// 经存取器代理到 _state（NotesState 实例），确保数据真源唯一、与「方法集合」解耦。
const { loadModule } = require('./__helpers__/testUtils');
const { TypewriterFeature: feature } = loadModule('handlers/features/typewriterFeature.js', ['TypewriterFeature']);

describe('共享状态单主 NotesState（解耦 B5）', () => {
  test('8 字段经存取器代理到 _state，数据真源唯一', () => {
    expect(feature._state).toBeDefined();
    // 读取走 getter：与 _state 同源
    expect(feature._notes).toBe(feature._state.notes);
    expect(feature._geo).toBe(feature._state.geo);
    expect(feature._spatial).toBe(feature._state.spatial);
    expect(feature._mountedCards).toBe(feature._state.mountedCards);
    expect(feature._links).toBe(feature._state.links);
    expect(feature._selected).toBe(feature._state.selected);
    expect(feature._canvasOffset).toBe(feature._state.canvasOffset);
    expect(feature._mode).toBe(feature._state.mode);
  });

  test('写入走 setter：改动反映到 _state（杜绝镜像漂移）', () => {
    const arr = [{ id: 'x', text: 'hi' }];
    feature._notes = arr;
    expect(feature._state.notes).toBe(arr);
    feature._mode = 'write';
    expect(feature._state.mode).toBe('write');
    feature._mode = 'notes'; // 复位，避免影响后续
  });

  test('8 个访问器是对象自有存取器（非数据属性），不存在平行副本', () => {
    for (const key of ['_notes', '_geo', '_spatial', '_mountedCards', '_links', '_selected', '_canvasOffset', '_mode']) {
      const d = Object.getOwnPropertyDescriptor(feature, key);
      expect(d).toBeDefined();
      expect(typeof d.get).toBe('function');
      expect(typeof d.set).toBe('function');
      expect(d.value).toBeUndefined();
    }
  });

  test('_resetState() 把 8 个 state 字段全部归零到 NotesState 默认值（唯一初始化入口）', () => {
    feature._notes = [{ id: 'z', text: 'dirty' }];
    feature._geo = { get() { return null; } };
    feature._spatial = { has() { return true; } };
    feature._mountedCards = new Map([['z', {}]]);
    feature._links = [{ from: 'a', to: 'b' }];
    feature._selected = new Set(['x']);
    feature._canvasOffset = { x: 40, y: 50, scale: 1.2 };
    feature._mode = 'mindmap';

    feature._resetState();

    expect(feature._state.notes).toEqual([]);
    expect(feature._state.geo).toBeNull();
    expect(feature._state.spatial).toBeNull();
    expect(feature._state.mountedCards).toBeNull();
    expect(feature._state.links).toEqual([]);
    expect(feature._state.selected).toBeNull();
    expect(feature._state.canvasOffset).toBeNull();
    expect(feature._state.mode).toBe('notes');
  });
});
