import React, { useState, useMemo } from "react";
import { Box, Typography, Menu, MenuItem } from "@mui/material";
import { ExpandMore } from "@mui/icons-material";
import FilterBar from "./FilterBar";
import type { ActiveFilter, PropertyConfig } from "./FilterBar";

export type CardGridSortBy = "name" | "lastModified";

interface CardGridTabProps<T> {
  items: T[];
  getKey: (item: T) => string;
  searchTerm: string;
  onSearchTermChange: (value: string) => void;
  sortBy: CardGridSortBy;
  onSortByChange: (value: CardGridSortBy) => void;
  /** Values a filter property reads off an item; an unknown property should return every searchable value. */
  getFilterValues: (item: T, property: string) => string[];
  placeholder: string;
  emptyMessage: string;
  renderCard: (item: T) => React.ReactNode;
  filterProperties?: PropertyConfig[];
}

const DEFAULT_FILTER_PROPERTIES: PropertyConfig[] = [
  { name: "Name", mode: "text" },
  { name: "Description", mode: "text" },
];

/**
 * The card-grid tab shell shared by the Glossaries Categories/Terms tabs and
 * the Data Domains Linked Data Products tab: a FilterBar with a "Sort by" pill,
 * a responsive card grid, and a centered empty state. Sorting is the caller's
 * job - this only reports the chosen axis through `onSortByChange`.
 */
function CardGridTab<T>({
  items,
  getKey,
  searchTerm,
  onSearchTermChange,
  sortBy,
  onSortByChange,
  getFilterValues,
  placeholder,
  emptyMessage,
  renderCard,
  filterProperties = DEFAULT_FILTER_PROPERTIES,
}: CardGridTabProps<T>) {
  const [sortAnchorEl, setSortAnchorEl] = useState<null | HTMLElement>(null);
  const [activeFilters, setActiveFilters] = useState<ActiveFilter[]>([]);
  const [sortMenuWidth, setSortMenuWidth] = useState<number>(0);

  const handleSortClick = (event: React.MouseEvent<HTMLElement>) => {
    setSortAnchorEl(event.currentTarget);
    setSortMenuWidth(event.currentTarget.clientWidth);
  };

  const handleSortClose = () => {
    setSortAnchorEl(null);
  };

  const handleSortSelect = (criteria: CardGridSortBy) => {
    if (criteria !== sortBy) {
      onSortByChange(criteria);
    }
    handleSortClose();
  };

  // Apply active filters on top of parent-filtered items
  const displayItems = useMemo(() => {
    if (activeFilters.length === 0) return items;
    return items.filter((item) => {
      // AND/OR logic: group by OR separators
      const filterGroups: ActiveFilter[][] = [];
      let currentGroup: ActiveFilter[] = [];
      activeFilters.forEach((filter) => {
        if (filter.isOr && currentGroup.length > 0) {
          filterGroups.push(currentGroup);
          currentGroup = [filter];
        } else {
          currentGroup.push(filter);
        }
      });
      if (currentGroup.length > 0) filterGroups.push(currentGroup);

      return filterGroups.some((group) =>
        group.every((filter) =>
          filter.values.some((value) => {
            const lower = value.toLowerCase();
            return getFilterValues(item, filter.property).some((candidate) =>
              (candidate || "").toLowerCase().includes(lower)
            );
          })
        )
      );
    });
  }, [items, activeFilters, getFilterValues]);

  return (
    <Box sx={{ height: "100%" }}>
      <Box
        sx={{
          display: "flex",
          flexDirection: "column",
          height: "100%",
        }}
      >
        {/* Header Section (Search/Sort) */}
        <Box sx={{ mb: 3, flexShrink: 0 }}>
          <FilterBar
            filterText={searchTerm}
            onFilterTextChange={onSearchTermChange}
            propertyNames={filterProperties}
            activeFilters={activeFilters}
            onActiveFiltersChange={setActiveFilters}
            marginLeft="0px"
            placeholder={placeholder}
            showTextInFilterMenu
            endContent={
              <div style={{ display: "flex", alignItems: "center", gap: "8px", flexShrink: 0 }}>
                <Box
                  onClick={handleSortClick}
                  sx={{
                    display: "flex",
                    alignItems: "center",
                    width: "fit-content",
                    height: "36px",
                    background: "#FFFFFF",
                    border: "1px solid #D6D9E8",
                    borderRadius: "7.5px",
                    padding: "0 12px",
                    gap: "6px",
                    cursor: "pointer",
                    boxSizing: "border-box"
                  }}
                >
                  <Typography sx={{
                    fontSize: "14px",
                    fontFamily: '"Google Sans", sans-serif',
                    whiteSpace: "nowrap"
                  }}>
                    <span style={{ color: "#6A6E7C", fontWeight: 400 }}>
                      Sort by&nbsp;
                    </span>
                    <span style={{ color: "#0C1226", fontWeight: 600 }}>
                      {sortBy === 'name' ? 'Name' : 'Last modified'}
                    </span>
                  </Typography>

                  <ExpandMore
                    sx={{
                      color: "#6A6E7C",
                      transform: sortAnchorEl ? "rotate(180deg)" : "rotate(0deg)",
                      transition: "transform 0.3s ease",
                    }}
                  />
                </Box>
              </div>
            }
          />
          <Menu
            anchorEl={sortAnchorEl}
            open={Boolean(sortAnchorEl)}
            onClose={handleSortClose}
            anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
            transformOrigin={{ vertical: 'top', horizontal: 'left' }}
            PaperProps={{
              style: {
                marginTop: '4px',
                borderRadius: '8px',
                boxShadow: '0px 1px 2px rgba(0,0,0,0.3), 0px 2px 6px 2px rgba(0,0,0,0.15)',
                width: sortMenuWidth > 0 ? `${sortMenuWidth}px` : 'auto',
              },
            }}
          >
            <MenuItem
              onClick={() => handleSortSelect("name")}
              sx={{
                fontSize: '14px',
                fontFamily: '"Google Sans Text", sans-serif',
                fontWeight: sortBy === 'name' ? '600' : '400',
                color: sortBy === 'name' ? '#022FCD' : '#0C1226',
                backgroundColor: sortBy === 'name' ? '#F8FAFD' : 'transparent',
              }}
            >
              Name
            </MenuItem>
            <MenuItem
              onClick={() => handleSortSelect("lastModified")}
              sx={{
                fontSize: '14px',
                fontFamily: '"Google Sans Text", sans-serif',
                fontWeight: sortBy === 'lastModified' ? '600' : '400',
                color: sortBy === 'lastModified' ? '#022FCD' : '#0C1226',
                backgroundColor: sortBy === 'lastModified' ? '#F8FAFD' : 'transparent',
              }}
            >
              Last modified
            </MenuItem>
          </Menu>
        </Box>

        {/* Conditional Body: Empty State OR Grid */}
        {displayItems.length === 0 ? (
          <Box
            sx={{
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              height: "100%",
              opacity: 1,
              gap: 2,
            }}
          >
            <Typography variant="body1" color="#0C1226CC">
              {emptyMessage}
            </Typography>
          </Box>
        ) : (
          <Box
            sx={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fill, minmax(340px, 1fr))",
              gap: "16px",
              width: "100%",
              overflowY: "auto",
              minHeight: 0,
              // The cards' hover scale/shadow would be clipped by overflow
              // without this inset-and-pull-back pair.
              pb: 2,
              px: 1,
              mx: -1,
              pt: 1,
              mt: -1,
            }}
          >
            {displayItems.map((item) => (
              <React.Fragment key={getKey(item)}>{renderCard(item)}</React.Fragment>
            ))}
          </Box>
        )}
      </Box>
    </Box>
  );
}

export default CardGridTab;
