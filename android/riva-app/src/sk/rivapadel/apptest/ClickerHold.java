package sk.rivapadel.apptest;

import java.util.HashMap;
import java.util.Map;

final class ClickerHold {
    static final long UNDO_AFTER_MS = 1200;
    private static final class Press {
        final int key;
        final int team;
        final long at;
        Press(int key, int team, long at) {
            this.key = key;
            this.team = team;
            this.at = at;
        }
    }

    private final Map<Integer, Press> presses = new HashMap<>();

    void start(int id, int key, int team, long at) {
        presses.put(id, new Press(key, team, at));
    }

    String release(int id, int key, int team, long at, boolean cancelled) {
        Press press = presses.remove(id);
        if (press == null || press.key != key || press.team != team || cancelled || at < press.at) return null;
        if (at - press.at >= UNDO_AFTER_MS) return team == 0 ? "F17" : "F18";
        return team == 0 ? "F15" : "F16";
    }

    void clear() { presses.clear(); }
}
