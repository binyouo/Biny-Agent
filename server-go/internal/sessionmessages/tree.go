package sessionmessages

import (
	"context"
	"sort"
)

type treeNode struct {
	id         string
	parentID   string
	hasParent  bool
	slotID     string
	eventIndex int
}

// buildActiveBranch implements README section 6 step 2.
func buildActiveBranch(ctx context.Context, ordered []eventLine) ([]treeNode, map[string]bool, error) {
	var nodes []treeNode
	for index, record := range ordered {
		if err := checkContext(ctx); err != nil {
			return nil, nil, err
		}
		event := record.event
		kind := eventType(event)
		if kind != "agent_message" && (kind != "user_message" || boolField(event, "auditOnly")) {
			continue
		}
		id, hasID := stringField(event, "messageId")
		if !hasID || id == "" {
			continue
		}
		parentID, hasParent := stringField(event, "parentMessageId")
		slotID := id
		if slot, hasSlot := stringField(event, "slotId"); hasSlot {
			slotID = slot
		}
		nodes = append(nodes, treeNode{
			id: id, parentID: parentID, hasParent: hasParent,
			slotID: slotID, eventIndex: index,
		})
	}
	if len(nodes) == 0 {
		return nil, map[string]bool{}, nil
	}
	byID := map[string]int{}
	for index := range nodes {
		byID[nodes[index].id] = index
	}
	pathFor := func(start int) (map[string]bool, error) {
		path := map[string]bool{}
		current := start
		for {
			if err := checkContext(ctx); err != nil {
				return nil, err
			}
			node := nodes[current]
			if path[node.id] {
				break
			}
			path[node.id] = true
			if !node.hasParent {
				break
			}
			next, ok := byID[node.parentID]
			if !ok {
				break
			}
			current = next
		}
		return path, nil
	}

	type slotChoice struct {
		slot  string
		id    string
		order int
	}
	selected := map[string]slotChoice{}
	selectionCounter := 0
	for _, record := range ordered {
		if err := checkContext(ctx); err != nil {
			return nil, nil, err
		}
		if eventType(record.event) != "message_version_selected" {
			continue
		}
		slotID, _ := stringField(record.event, "slotId")
		messageID, _ := stringField(record.event, "messageId")
		selected[slotID] = slotChoice{slot: slotID, id: messageID, order: selectionCounter}
		selectionCounter++
	}
	if len(selected) == 0 {
		path, err := pathFor(len(nodes) - 1)
		return nodes, path, err
	}
	choicesOrdered := make([]slotChoice, 0, len(selected))
	for _, choice := range selected {
		choicesOrdered = append(choicesOrdered, choice)
	}
	sort.Slice(choicesOrdered, func(i, j int) bool { return choicesOrdered[i].order < choicesOrdered[j].order })
	choices := make([]string, len(choicesOrdered))
	all := map[string]bool{}
	for i, choice := range choicesOrdered {
		choices[i] = choice.id
		all[choice.id] = true
	}

	narrow := true
	for _, choice := range choicesOrdered {
		slotOf := choice.id
		if index, ok := byID[choice.id]; ok {
			slotOf = nodes[index].slotID
		}
		if slotOf != choice.slot {
			narrow = false
			break
		}
	}
	if narrow {
		if len(byID) != len(nodes) {
			narrow = false
		} else {
			for _, choice := range choicesOrdered {
				if _, ok := byID[choice.id]; !ok {
					narrow = false
					break
				}
			}
		}
	}
	target := all
	if narrow {
		children := map[string][]string{}
		roots := make([]string, 0)
		for _, node := range nodes {
			if err := checkContext(ctx); err != nil {
				return nil, nil, err
			}
			if !node.hasParent {
				roots = append(roots, node.id)
				continue
			}
			if _, ok := byID[node.parentID]; !ok {
				roots = append(roots, node.id)
				continue
			}
			children[node.parentID] = append(children[node.parentID], node.id)
		}
		type frame struct {
			id      string
			leaving bool
		}
		stack := make([]frame, 0, len(nodes)*2)
		for _, root := range roots {
			stack = append(stack, frame{id: root})
		}
		starts := map[string]int{}
		ends := map[string]int{}
		order := 0
		for len(stack) > 0 {
			if err := checkContext(ctx); err != nil {
				return nil, nil, err
			}
			top := stack[len(stack)-1]
			stack = stack[:len(stack)-1]
			if top.leaving {
				ends[top.id] = order
				continue
			}
			starts[top.id] = order
			order++
			stack = append(stack, frame{id: top.id, leaving: true})
			for _, child := range children[top.id] {
				stack = append(stack, frame{id: child})
			}
		}
		if len(starts) != len(byID) {
			narrow = false
		} else {
			ancestorOf := func(ancestor, descendant string) bool {
				start, ok := starts[ancestor]
				if !ok {
					return false
				}
				descendantStart, ok := starts[descendant]
				if !ok {
					return false
				}
				return start <= descendantStart && descendantStart < ends[ancestor]
			}
			narrowed := map[string]bool{}
			deepest := ""
			hasDeepest := false
			for i := len(choices) - 1; i >= 0; i-- {
				id := choices[i]
				if !hasDeepest || ancestorOf(deepest, id) {
					narrowed[id] = true
					deepest = id
					hasDeepest = true
				} else if ancestorOf(id, deepest) {
					narrowed[id] = true
				}
			}
			target = narrowed
		}
	}

	counts := map[string]int{}
	for startIndex := range nodes {
		if err := checkContext(ctx); err != nil {
			return nil, nil, err
		}
		if _, done := counts[nodes[startIndex].id]; done {
			continue
		}
		var trail []int
		positions := map[string]int{}
		current := startIndex
		for current >= 0 {
			if err := checkContext(ctx); err != nil {
				return nil, nil, err
			}
			id := nodes[current].id
			if _, done := counts[id]; done {
				break
			}
			if _, seen := positions[id]; seen {
				break
			}
			positions[id] = len(trail)
			trail = append(trail, current)
			if !nodes[current].hasParent {
				current = -1
				break
			}
			next, ok := byID[nodes[current].parentID]
			if !ok {
				current = -1
				break
			}
			current = next
		}
		count := 0
		cycleStart := -1
		if current >= 0 {
			currentID := nodes[current].id
			if value, ok := counts[currentID]; ok {
				count = value
			}
			if position, ok := positions[currentID]; ok {
				cycleStart = position
			}
		}
		if cycleStart >= 0 {
			cycle := trail[cycleStart:]
			count = 0
			for _, item := range cycle {
				if target[nodes[item].id] {
					count++
				}
			}
			for _, item := range cycle {
				counts[nodes[item].id] = count
			}
			trail = trail[:cycleStart]
		}
		for i := len(trail) - 1; i >= 0; i-- {
			id := nodes[trail[i]].id
			if target[id] {
				count++
			}
			counts[id] = count
		}
	}

	leaf := len(nodes) - 1
	for i := len(nodes) - 1; i >= 0; i-- {
		if counts[nodes[i].id] == len(target) {
			leaf = i
			break
		}
	}
	path, err := pathFor(leaf)
	return nodes, path, err
}
